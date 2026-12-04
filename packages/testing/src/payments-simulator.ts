import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/**
 * A payments-provider simulator for end-to-end tests: it speaks the subset of the Stripe API the
 * platform's Stripe adapter uses (packages/core/src/payments/stripe.ts) and plays the provider's
 * part — connected accounts whose verification is approved at once, checkout pages where a test
 * "pays" or cancels, refunds, disputes, transfers — and sends the provider's signed webhooks back
 * to the API, so a clinic's receiving account, its charges and the patient's payment run end to
 * end without any real provider or money.
 *
 * Test tooling only: it lives in @af/testing (never in a production image), refuses to start
 * when NODE_ENV or SERVER_ROLE is "production", and the API refuses PAYMENTS_SIMULATOR_URL in
 * production (packages/core/src/payments/simulator.ts). State is in memory.
 */
export interface PaymentsSimulatorOptions {
  readonly port: number;
  readonly host?: string;
  /** The address browsers use for the simulator's own pages (checkout, onboarding). */
  readonly publicUrl: string;
  /** The API's Stripe webhook endpoint (…/v1/webhooks/payments/stripe). */
  readonly webhookUrl: string;
  /** The webhook signing secret the API is configured with (STRIPE_WEBHOOK_SECRET). */
  readonly webhookSecret: string;
}

type Obj = Record<string, unknown>;

interface Session {
  id: string;
  mode: 'payment' | 'subscription';
  account: string | null;
  status: 'open' | 'complete' | 'expired';
  paymentStatus: 'unpaid' | 'paid';
  amount: number;
  currency: string;
  reference: string | null;
  metadata: Obj;
  successUrl: string;
  cancelUrl: string;
  customer: string | null;
  paymentIntent: string | null;
  subscription: string | null;
  description: string;
  created: number;
}

interface PaymentIntent {
  id: string;
  account: string | null;
  amount: number;
  currency: string;
  status: 'succeeded' | 'canceled' | 'requires_payment_method';
  refunded: number;
  disputed: boolean;
  metadata: Obj;
  created: number;
}

const now = () => Math.floor(Date.now() / 1000);
const id = (prefix: string) => `${prefix}_sim_${randomBytes(12).toString('hex')}`;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Stripe's nested form encoding back into objects: a[b][0][c]=1 → { a: { b: [{ c: '1' }] } }. */
/** A form value as text (nested values are not text: the fallback). */
function str(v: unknown, fallback: string): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : fallback;
}

export function parseStripeForm(body: string): Obj {
  const root: Obj = {};
  for (const [rawKey, value] of new URLSearchParams(body)) {
    const parts = rawKey.split(/\[|\]\[|\]/).filter((p, i) => i === 0 || p !== '');
    let node: Obj | unknown[] = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      const key: string | number = Array.isArray(node) ? Number(part) : part;
      const container = node as Record<string | number, unknown>;
      if (last) {
        container[key] = value;
        return;
      }
      const nextIsIndex = /^\d+$/.test(parts[i + 1]!);
      container[key] ??= nextIsIndex ? [] : {};
      node = container[key] as Obj | unknown[];
    });
  }
  return root;
}

function refuseProduction(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV === 'production' || env.SERVER_ROLE === 'production') {
    throw new Error('The payments simulator is test tooling: it never runs in production.');
  }
}

export class PaymentsSimulator {
  private server: Server | null = null;
  private readonly accounts = new Map<string, Obj>();
  private readonly sessions = new Map<string, Session>();
  private readonly intents = new Map<string, PaymentIntent>();
  private readonly idempotent = new Map<string, unknown>();
  /** Webhooks the API answered with an error, for the test's diagnostics. */
  readonly webhookFailures: string[] = [];

  constructor(private readonly options: PaymentsSimulatorOptions) {
    refuseProduction(process.env);
  }

  start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.route(req, res).catch((error: unknown) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'api_error', message: (error as Error).message } }));
      });
    });
    return new Promise((resolve) =>
      this.server!.listen(this.options.port, this.options.host ?? '127.0.0.1', resolve),
    );
  }

  stop(): Promise<void> {
    return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private get publicUrl(): string {
    return this.options.publicUrl.replace(/\/+$/, '');
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://simulator');
    const body = await new Promise<string>((resolve) => {
      let data = '';
      req.on('data', (c: Buffer) => (data += c.toString('utf8')));
      req.on('end', () => resolve(data));
    });
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const notFound = () =>
      json(404, {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: `No such resource: ${path}`,
        },
      });

    if (path === '/health') return json(200, { ok: true });

    // ── The simulator's own pages and controls (the provider's side a person would see) ──
    let m: RegExpExecArray | null;
    if ((m = /^\/sim\/checkout\/(cs_sim_\w+)$/.exec(path)) && method === 'GET') {
      const s = this.sessions.get(m[1]!);
      if (!s) return notFound();
      return this.checkoutPage(res, s);
    }
    if ((m = /^\/sim\/checkout\/(cs_sim_\w+)\/(pay|cancel)$/.exec(path)) && method === 'POST') {
      const s = this.sessions.get(m[1]!);
      if (!s) return notFound();
      if (m[2] === 'cancel') {
        res.writeHead(303, { location: s.cancelUrl });
        return void res.end();
      }
      if (s.status === 'open') await this.pay(s);
      res.writeHead(303, { location: s.successUrl });
      return void res.end();
    }
    if ((m = /^\/sim\/onboarding\/(acct_sim_\w+)$/.exec(path)) && method === 'GET') {
      const back = url.searchParams.get('return') ?? '/';
      res.writeHead(303, { location: back });
      return void res.end();
    }
    if (path === '/sim/disputes' && method === 'POST') {
      // A patient disputes a paid charge at the bank: the provider notifies the platform.
      const input = JSON.parse(body || '{}') as { paymentIntent?: string };
      const pi = input.paymentIntent ? this.intents.get(input.paymentIntent) : undefined;
      if (!pi || pi.status !== 'succeeded')
        return json(400, {
          error: { message: 'paymentIntent must be a paid payment intent of this simulator' },
        });
      pi.disputed = true;
      const dispute = {
        id: id('dp'),
        object: 'dispute',
        payment_intent: pi.id,
        charge: `ch_${pi.id.slice(3)}`,
        amount: pi.amount,
        currency: pi.currency,
        reason: 'product_not_received',
        status: 'needs_response',
        evidence_details: { due_by: now() + 7 * 86_400 },
      };
      await this.webhook('charge.dispute.created', dispute, pi.account);
      return json(200, dispute);
    }

    // ── The Stripe API subset ──
    if (!path.startsWith('/v1/')) return notFound();
    if (!/^Bearer sk_test_\w+$/.test(req.headers.authorization ?? '')) {
      return json(401, {
        error: {
          type: 'invalid_request_error',
          message: 'The simulator accepts test keys only (sk_test_…).',
        },
      });
    }
    const account = typeof req.headers['stripe-account'] === 'string' ? req.headers['stripe-account'] : null;
    const form = method === 'POST' ? parseStripeForm(body) : {};
    const key = req.headers['idempotency-key'];
    const cacheKey = typeof key === 'string' ? `${method} ${path} ${key}` : null;
    if (cacheKey && this.idempotent.has(cacheKey)) return json(200, this.idempotent.get(cacheKey));
    const ok = (value: unknown) => {
      if (cacheKey) this.idempotent.set(cacheKey, value);
      json(200, value);
    };

    if (path === '/v1/accounts' && method === 'POST') {
      const a: Obj = {
        ...this.approvedAccount(id('acct')),
        country: form.country ?? 'BR',
        email: form.email ?? null,
        business_profile: form.business_profile ?? {},
        metadata: form.metadata ?? {},
      };
      this.accounts.set(String(a.id), a);
      return ok(a);
    }
    if ((m = /^\/v1\/accounts\/(acct_\w+)$/.exec(path)) && method === 'GET') {
      // Accounts outlive the simulator's memory (the stack may restart it): any simulated account is approved.
      const a =
        this.accounts.get(m[1]!) ?? (m[1]!.startsWith('acct_sim_') ? this.approvedAccount(m[1]!) : undefined);
      return a ? json(200, a) : notFound();
    }
    if (path === '/v1/account_links' && method === 'POST') {
      const back = typeof form.return_url === 'string' ? form.return_url : '/';
      return ok({
        object: 'account_link',
        url: `${this.publicUrl}/sim/onboarding/${String(form.account)}?return=${encodeURIComponent(back)}`,
        expires_at: now() + 300,
      });
    }
    if (path === '/v1/customers' && method === 'POST') {
      return ok({
        id: id('cus'),
        object: 'customer',
        name: form.name ?? null,
        email: form.email ?? null,
        metadata: form.metadata ?? {},
      });
    }
    if (path === '/v1/checkout/sessions' && method === 'POST') {
      const item = ((form.line_items as Obj[] | undefined) ?? [])[0] ?? {};
      const price = (item.price_data as Obj | undefined) ?? {};
      const product = (price.product_data as Obj | undefined) ?? {};
      const s: Session = {
        id: id('cs'),
        mode: form.mode === 'subscription' ? 'subscription' : 'payment',
        account,
        status: 'open',
        paymentStatus: 'unpaid',
        amount: Number(price.unit_amount ?? 0) * Number(item.quantity ?? 1),
        currency: str(price.currency, 'brl'),
        reference: typeof form.client_reference_id === 'string' ? form.client_reference_id : null,
        metadata: (form.metadata as Obj | undefined) ?? {},
        successUrl: str(form.success_url, '/'),
        cancelUrl: str(form.cancel_url, '/'),
        customer: typeof form.customer === 'string' ? form.customer : null,
        paymentIntent: null,
        subscription: null,
        description: str(product.name, ''),
        created: now(),
      };
      this.sessions.set(s.id, s);
      return ok(this.sessionObject(s));
    }
    if ((m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(path)) && method === 'GET') {
      const s = this.sessions.get(m[1]!);
      return s
        ? json(200, this.sessionObject(s, [...url.searchParams.keys()].includes('expand[]')))
        : notFound();
    }
    if ((m = /^\/v1\/checkout\/sessions\/(cs_\w+)\/expire$/.exec(path)) && method === 'POST') {
      const s = this.sessions.get(m[1]!);
      if (!s) return notFound();
      if (s.status === 'open') s.status = 'expired';
      return ok(this.sessionObject(s));
    }
    if ((m = /^\/v1\/payment_intents\/(pi_\w+)$/.exec(path)) && method === 'GET') {
      const pi = this.intents.get(m[1]!);
      return pi ? json(200, this.intentObject(pi)) : notFound();
    }
    if ((m = /^\/v1\/payment_intents\/(pi_\w+)\/cancel$/.exec(path)) && method === 'POST') {
      const pi = this.intents.get(m[1]!);
      if (!pi) return notFound();
      if (pi.status !== 'succeeded') pi.status = 'canceled';
      return ok(this.intentObject(pi));
    }
    if (path === '/v1/refunds' && method === 'POST') {
      const pi = this.intents.get(String(form.payment_intent));
      if (!pi) return notFound();
      const amount = Number(form.amount ?? pi.amount - pi.refunded);
      pi.refunded = Math.min(pi.amount, pi.refunded + amount);
      return ok({ id: id('re'), object: 'refund', payment_intent: pi.id, amount, status: 'succeeded' });
    }
    if ((m = /^\/v1\/disputes\/(dp_\w+)$/.exec(path)) && method === 'POST') {
      return ok({
        id: m[1],
        object: 'dispute',
        status: form.submit === 'true' ? 'under_review' : 'needs_response',
      });
    }
    if (path === '/v1/transfers' && method === 'POST') {
      return ok({
        id: id('tr'),
        object: 'transfer',
        amount: Number(form.amount ?? 0),
        currency: form.currency,
        destination: form.destination,
        reversed: false,
      });
    }
    if (path === '/v1/billing_portal/sessions' && method === 'POST') {
      return ok({
        id: id('bps'),
        object: 'billing_portal.session',
        url: `${this.publicUrl}/sim/portal?return=${encodeURIComponent(str(form.return_url, '/'))}`,
      });
    }
    if ((m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(path))) {
      if (method === 'DELETE') return ok({ id: m[1], object: 'subscription', status: 'canceled' });
      return ok({
        id: m[1],
        object: 'subscription',
        status: 'active',
        cancel_at_period_end: form.cancel_at_period_end === 'true',
        items: { data: [{ id: `si_${m[1]!.slice(4)}`, price: { product: `prod_${m[1]!.slice(4)}` } }] },
      });
    }
    if ((m = /^\/v1\/invoices\/(in_\w+)\/pay$/.exec(path)) && method === 'POST') {
      return ok({ id: m[1], object: 'invoice', status: 'paid' });
    }
    return notFound();
  }

  /** The simulated provider approves every verification at once. */
  private approvedAccount(accountId: string): Obj {
    return {
      id: accountId,
      object: 'account',
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements: { currently_due: [], past_due: [], disabled_reason: null },
    };
  }

  private sessionObject(s: Session, expand = false): Obj {
    const pi = s.paymentIntent ? this.intents.get(s.paymentIntent) : undefined;
    return {
      id: s.id,
      object: 'checkout.session',
      mode: s.mode,
      status: s.status,
      payment_status: s.paymentStatus,
      amount_total: s.amount,
      currency: s.currency,
      client_reference_id: s.reference,
      metadata: s.metadata,
      customer: s.customer,
      subscription: s.subscription,
      payment_intent: expand && pi ? this.intentObject(pi) : (s.paymentIntent ?? null),
      url: s.status === 'open' ? `${this.publicUrl}/sim/checkout/${s.id}` : null,
      expires_at: s.created + 86_400,
    };
  }

  private intentObject(pi: PaymentIntent): Obj {
    return {
      id: pi.id,
      object: 'payment_intent',
      amount: pi.amount,
      currency: pi.currency,
      status: pi.status,
      metadata: pi.metadata,
      latest_charge: {
        id: `ch_${pi.id.slice(3)}`,
        object: 'charge',
        created: pi.created,
        amount_refunded: pi.refunded,
        disputed: pi.disputed,
        payment_method_details: { type: 'card', card: { installments: null } },
      },
    };
  }

  /** The patient paid on the checkout page: the provider records it and notifies the platform. */
  private async pay(s: Session): Promise<void> {
    s.status = 'complete';
    s.paymentStatus = 'paid';
    if (s.mode === 'subscription') {
      s.customer ??= id('cus');
      s.subscription = id('sub');
      await this.webhook('checkout.session.completed', this.sessionObject(s), s.account);
      return;
    }
    const pi: PaymentIntent = {
      id: id('pi'),
      account: s.account,
      amount: s.amount,
      currency: s.currency,
      status: 'succeeded',
      refunded: 0,
      disputed: false,
      metadata: { ...s.metadata },
      created: now(),
    };
    this.intents.set(pi.id, pi);
    s.paymentIntent = pi.id;
    await this.webhook('checkout.session.completed', this.sessionObject(s), s.account);
  }

  /** A Stripe-signed event (t=…,v1=HMAC-SHA256 of "t.body") posted to the API, like the provider's. */
  private async webhook(type: string, object: Obj, account: string | null): Promise<void> {
    const event = {
      id: id('evt'),
      object: 'event',
      type,
      created: now(),
      api_version: '2024-06-20',
      ...(account ? { account } : {}),
      data: { object },
    };
    const raw = JSON.stringify(event);
    const t = now();
    const signature = createHmac('sha256', this.options.webhookSecret).update(`${t}.${raw}`).digest('hex');
    const res = await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${signature}` },
      body: raw,
    });
    if (!res.ok) this.webhookFailures.push(`${type}: HTTP ${res.status} ${await res.text()}`);
  }

  private checkoutPage(res: ServerResponse, s: Session): void {
    const amount = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: s.currency.toUpperCase(),
    }).format(s.amount / 100);
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pagamento simulado</title></head>
<body style="font-family:system-ui;max-width:28rem;margin:3rem auto;padding:0 1rem">
<h1>Pagamento simulado</h1>
<p>Simulador de pagamentos para testes: nenhum dinheiro real é movimentado.</p>
<p><strong>${escapeHtml(s.description)}</strong></p>
<p data-amount>${escapeHtml(amount)}</p>
${
  s.status === 'open'
    ? `<form method="post" action="/sim/checkout/${s.id}/pay"><button type="submit">Pagar (simulação)</button></form>
<form method="post" action="/sim/checkout/${s.id}/cancel"><button type="submit">Cancelar</button></form>`
    : `<p>Esta sessão já foi ${s.status === 'complete' ? 'paga' : 'encerrada'}.</p>`
}
</body></html>`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' });
    res.end(html);
  }
}

/** Starts the simulator from the environment (CI and local end-to-end stacks). */
export async function startPaymentsSimulatorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PaymentsSimulator> {
  refuseProduction(env);
  const base = env.PAYMENTS_SIMULATOR_URL;
  const secret = env.STRIPE_WEBHOOK_SECRET;
  const api = env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';
  if (!base || !secret) throw new Error('PAYMENTS_SIMULATOR_URL and STRIPE_WEBHOOK_SECRET are required');
  const url = new URL(base);
  const sim = new PaymentsSimulator({
    port: Number(url.port || 80),
    host: env.PAYMENTS_SIMULATOR_HOST ?? '127.0.0.1',
    publicUrl: base,
    webhookUrl: `${api.replace(/\/+$/, '')}/v1/webhooks/payments/stripe`,
    webhookSecret: secret,
  });
  await sim.start();
  return sim;
}
