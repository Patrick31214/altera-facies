import { createHmac } from 'node:crypto';
import type { FetchLike } from '../src/payments/http';

/**
 * Simulated payment providers for tests: the request and response shapes of Stripe, Asaas,
 * Pagar.me and Mercado Pago as documented, served from memory. No network call ever leaves the
 * test process. Every request is recorded for assertions.
 */
export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Obj = Record<string, unknown>;
type Handler = (req: Recorded, m: RegExpExecArray) => { status?: number; body: unknown };

export const SECRETS = {
  stripe: { secretKey: 'sk_test_fake', webhookSecret: 'whsec_platform', connectWebhookSecret: 'whsec_connect' },
  asaas: { apiKey: '$aact_fake', webhookToken: 'asaas-token-123', environment: 'sandbox' as const },
  pagarme: { secretKey: 'sk_pagarme_fake', webhookSecret: 'pagarme-hook-secret', platformRecipientId: 're_platform' },
  mercadopago: { clientId: 'mp-client', clientSecret: 'mp-secret', webhookSecret: 'mp-webhook-secret' },
};

function parseForm(body: string | undefined): Obj {
  const out: Obj = {};
  for (const pair of (body ?? '').split('&').filter(Boolean)) {
    const [k, v] = pair.split('=').map((x) => decodeURIComponent(x)) as [string, string];
    out[k] = v;
  }
  return out;
}

export class FakeProviders {
  readonly requests: Recorded[] = [];
  readonly state = {
    stripeSessions: new Map<string, Obj>(),
    stripeIntents: new Map<string, Obj>(),
    stripeAccounts: new Map<string, Obj>(),
    asaasPayments: new Map<string, Obj>(),
    asaasAccountStatus: 'PENDING' as string,
    pagarmeOrders: new Map<string, Obj>(),
    pagarmeRecipients: new Map<string, Obj>(),
    mpPayments: new Map<string, Obj>(),
  };
  private seq = 0;
  /** When set, the next request fails like a provider outage. */
  failNext: number | null = null;
  private readonly routes: [string, RegExp, Handler][] = [];

  constructor() {
    const S = this.state;
    const id = (p: string) => `${p}${(++this.seq).toString().padStart(6, '0')}`;
    // ── Stripe ──
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions$/, (r) => {
      const f = parseForm(r.body);
      const s: Obj = { id: id('cs_test_'), object: 'checkout.session', url: `https://checkout.stripe.com/c/pay/${this.seq}`, status: 'open', mode: f.mode, payment_status: 'unpaid', amount_total: Number(f['line_items[0][price_data][unit_amount]']), currency: f['line_items[0][price_data][currency]'], client_reference_id: f.client_reference_id };
      S.stripeSessions.set(String(s.id), s);
      return { body: s };
    });
    this.on('GET', /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/([^/?]+)/, (_r, m) => ({ body: S.stripeSessions.get(m[1] as string) ?? {} }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/([^/]+)\/expire$/, (_r, m) => {
      const s = S.stripeSessions.get(m[1] as string)!;
      s.status = 'expired';
      return { body: s };
    });
    this.on('GET', /^https:\/\/api\.stripe\.com\/v1\/payment_intents\/([^/?]+)/, (_r, m) => ({ body: S.stripeIntents.get(m[1] as string) ?? { status: 'requires_payment_method' } }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/refunds$/, (r) => {
      const f = parseForm(r.body);
      const pi = S.stripeIntents.get(String(f.payment_intent));
      const charge = (pi?.latest_charge ?? {}) as Obj;
      charge.amount_refunded = Number(charge.amount_refunded ?? 0) + Number(f.amount);
      return { body: { id: id('re_'), object: 'refund', status: 'succeeded', amount: Number(f.amount), payment_intent: f.payment_intent } };
    });
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/accounts$/, (r) => {
      const f = parseForm(r.body);
      const a: Obj = { id: id('acct_'), country: f.country, charges_enabled: false, payouts_enabled: false, details_submitted: false, requirements: { currently_due: ['external_account'], past_due: [] } };
      S.stripeAccounts.set(String(a.id), a);
      return { body: a };
    });
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/account_links$/, () => ({ body: { object: 'account_link', url: `https://connect.stripe.com/setup/e/${this.seq}` } }));
    this.on('GET', /^https:\/\/api\.stripe\.com\/v1\/accounts\/([^/?]+)$/, (_r, m) => ({ body: S.stripeAccounts.get(m[1] as string) ?? {} }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/transfers$/, (r) => {
      const f = parseForm(r.body);
      return { body: { id: id('tr_'), amount: Number(f.amount), currency: f.currency, destination: f.destination, reversed: false } };
    });
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/disputes\/([^/]+)$/, (_r, m) => ({ body: { id: m[1], status: 'under_review' } }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/customers$/, () => ({ body: { id: id('cus_') } }));
    this.on('GET', /^https:\/\/api\.stripe\.com\/v1\/subscriptions\/([^/?]+)$/, (_r, m) => ({ body: { id: m[1], items: { data: [{ id: 'si_1', price: { product: 'prod_1' } }] } } }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/subscriptions\/([^/]+)$/, (_r, m) => ({ body: { id: m[1] } }));
    this.on('DELETE', /^https:\/\/api\.stripe\.com\/v1\/subscriptions\/([^/]+)$/, (_r, m) => ({ body: { id: m[1], status: 'canceled' } }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/billing_portal\/sessions$/, () => ({ body: { id: 'bps_1', url: 'https://billing.stripe.com/p/session/test_1' } }));
    this.on('POST', /^https:\/\/api\.stripe\.com\/v1\/invoices\/([^/]+)\/pay$/, (_r, m) => ({ body: { id: m[1], status: 'paid' } }));
    // ── Asaas ──
    const asaas = 'https:\\/\\/api-sandbox\\.asaas\\.com\\/v3';
    this.on('GET', new RegExp(`^${asaas}/customers\\?`), () => ({ body: { data: [] } }));
    this.on('POST', new RegExp(`^${asaas}/customers$`), () => ({ body: { id: id('cus_') } }));
    this.on('POST', new RegExp(`^${asaas}/payments$`), (r) => {
      const b = JSON.parse(r.body ?? '{}') as Obj;
      const p: Obj = { id: id('pay_'), status: 'PENDING', value: b.value, netValue: Number(b.value) - 0.99, billingType: b.billingType, externalReference: b.externalReference, dueDate: b.dueDate, invoiceUrl: `https://sandbox.asaas.com/i/${this.seq}`, bankSlipUrl: `https://sandbox.asaas.com/b/pdf/${this.seq}`, nossoNumero: '12345678' };
      S.asaasPayments.set(String(p.id), p);
      return { body: p };
    });
    this.on('GET', new RegExp(`^${asaas}/payments/([^/]+)/pixQrCode$`), () => ({ body: { encodedImage: 'iVBOR', payload: '00020126580014br.gov.bcb.pix0136fake', expirationDate: '2026-12-31 23:59:59' } }));
    this.on('GET', new RegExp(`^${asaas}/payments/([^/?]+)$`), (_r, m) => ({ body: S.asaasPayments.get(m[1] as string) ?? {} }));
    this.on('DELETE', new RegExp(`^${asaas}/payments/([^/]+)$`), (_r, m) => {
      const p = S.asaasPayments.get(m[1] as string);
      if (p) p.deleted = true;
      return { body: { deleted: true, id: m[1] } };
    });
    this.on('POST', new RegExp(`^${asaas}/payments/([^/]+)/refund$`), (r, m) => {
      const p = S.asaasPayments.get(m[1] as string)!;
      const b = JSON.parse(r.body ?? '{}') as Obj;
      const refunds = ((p.refunds as Obj[] | undefined) ?? []).concat([{ id: id('rfd_'), value: b.value, status: 'DONE' }]);
      p.refunds = refunds;
      if (Number(b.value) >= Number(p.value)) p.status = 'REFUNDED';
      return { body: p };
    });
    this.on('POST', new RegExp(`^${asaas}/paymentLinks$`), () => ({ body: { id: id('lnk_'), url: `https://sandbox.asaas.com/c/${this.seq}` } }));
    this.on('POST', new RegExp(`^${asaas}/accounts$`), () => ({ body: { id: id('acc_'), walletId: id('wal_'), apiKey: '$aact_sub_secret_key' } }));
    this.on('GET', new RegExp(`^${asaas}/myAccount/documents$`), () => ({ body: { data: [{ id: 'doc1', status: 'NOT_SENT', onboardingUrl: 'https://sandbox.asaas.com/onboarding/doc1' }] } }));
    this.on('GET', new RegExp(`^${asaas}/myAccount/status$`), () => {
      const ok = S.asaasAccountStatus === 'APPROVED';
      return { body: { general: S.asaasAccountStatus, commercialInfo: ok ? 'APPROVED' : 'PENDING', bankAccountInfo: ok ? 'APPROVED' : 'PENDING', documentation: ok ? 'APPROVED' : 'PENDING' } };
    });
    this.on('POST', new RegExp(`^${asaas}/transfers$`), (r) => {
      const b = JSON.parse(r.body ?? '{}') as Obj;
      return { body: { id: id('tra_'), status: 'PENDING', value: b.value } };
    });
    this.on('POST', new RegExp(`^${asaas}/subscriptions$`), () => ({ body: { id: id('sub_') } }));
    this.on('POST', new RegExp(`^${asaas}/subscriptions/([^/]+)$`), (_r, m) => ({ body: { id: m[1] } }));
    this.on('DELETE', new RegExp(`^${asaas}/subscriptions/([^/]+)$`), (_r, m) => ({ body: { deleted: true, id: m[1] } }));
    // ── Pagar.me ──
    const pg = 'https:\\/\\/api\\.pagar\\.me\\/core\\/v5';
    this.on('POST', new RegExp(`^${pg}/recipients$`), () => {
      const r: Obj = { id: id('re_'), status: 'registration', kyc_details: { status: 'pending' } };
      S.pagarmeRecipients.set(String(r.id), r);
      return { body: r };
    });
    this.on('POST', new RegExp(`^${pg}/recipients/([^/]+)/kyc_link$`), () => ({ body: { url: 'https://pagar.me/kyc/abc', base64_qrcode: 'x' } }));
    this.on('GET', new RegExp(`^${pg}/recipients/([^/]+)$`), (_r, m) => ({ body: S.pagarmeRecipients.get(m[1] as string) ?? {} }));
    this.on('POST', new RegExp(`^${pg}/orders$`), (r) => {
      const b = JSON.parse(r.body ?? '{}') as Obj;
      const amount = Number(((b.items as Obj[])[0] as Obj).amount);
      const o: Obj = { id: id('or_'), code: b.code, amount, currency: 'BRL', status: 'pending', checkouts: [{ id: id('chk_'), payment_url: `https://payment-link.pagar.me/${this.seq}` }], charges: [{ id: id('ch_'), status: 'pending', amount }] };
      S.pagarmeOrders.set(String(o.id), o);
      return { body: o };
    });
    this.on('GET', new RegExp(`^${pg}/orders/([^/]+)$`), (_r, m) => ({ body: S.pagarmeOrders.get(m[1] as string) ?? {} }));
    this.on('DELETE', new RegExp(`^${pg}/charges/([^/]+)$`), (r, m) => {
      const b = JSON.parse(r.body ?? '{}') as Obj;
      for (const o of S.pagarmeOrders.values()) {
        const c = ((o.charges as Obj[]) ?? []).find((x) => x.id === m[1]);
        if (c) {
          c.canceled_amount = Number(c.canceled_amount ?? 0) + Number(b.amount ?? c.amount);
          if (c.status === 'pending') c.status = 'canceled';
          return { body: { ...c, last_transaction: { id: id('tran_'), status: 'refunded' } } };
        }
      }
      return { status: 404, body: { message: 'not found' } };
    });
    this.on('PATCH', new RegExp(`^${pg}/orders/([^/]+)/closed$`), (_r, m) => {
      const o = S.pagarmeOrders.get(m[1] as string)!;
      o.status = 'canceled';
      return { body: o };
    });
    // ── Mercado Pago ──
    this.on('POST', /^https:\/\/api\.mercadopago\.com\/oauth\/token$/, (r) => {
      const b = JSON.parse(r.body ?? '{}') as Obj;
      return { body: { access_token: `APP_USR-${b.grant_type === 'refresh_token' ? 'refreshed' : 'seller'}-token`, refresh_token: 'TG-refresh', user_id: 987654321, public_key: 'APP_USR-public', expires_in: 15_552_000 } };
    });
    this.on('GET', /^https:\/\/api\.mercadopago\.com\/users\/me$/, () => ({ body: { id: 987654321, status: { site_status: 'active' } } }));
    this.on('POST', /^https:\/\/api\.mercadopago\.com\/checkout\/preferences$/, () => ({ body: { id: `${id('pref-')}`, init_point: `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${this.seq}` } }));
    this.on('PUT', /^https:\/\/api\.mercadopago\.com\/checkout\/preferences\/([^/]+)$/, (_r, m) => ({ body: { id: m[1] } }));
    this.on('GET', /^https:\/\/api\.mercadopago\.com\/v1\/payments\/search\?external_reference=([^&]+)/, (_r, m) => ({
      body: { results: [...S.mpPayments.values()].filter((p) => p.external_reference === decodeURIComponent(m[1] as string)) },
    }));
    this.on('PUT', /^https:\/\/api\.mercadopago\.com\/v1\/payments\/(\d+)$/, (_r, m) => {
      const p = S.mpPayments.get(m[1] as string);
      if (p) p.status = 'cancelled';
      return { body: p ?? {} };
    });
    this.on('GET', /^https:\/\/api\.mercadopago\.com\/v1\/payments\/(\d+)$/, (_r, m) => ({ body: S.mpPayments.get(m[1] as string) ?? {} }));
    this.on('POST', /^https:\/\/api\.mercadopago\.com\/v1\/payments\/(\d+)\/refunds$/, (r, m) => {
      const p = S.mpPayments.get(m[1] as string)!;
      const b = JSON.parse(r.body ?? '{}') as Obj;
      p.transaction_amount_refunded = Number(p.transaction_amount_refunded ?? 0) + Number(b.amount);
      return { body: { id: 7001, status: 'approved', amount: b.amount } };
    });
  }

  private on(method: string, re: RegExp, h: Handler) {
    this.routes.push([method, re, h]);
  }

  readonly fetch: FetchLike = (url, init) => {
    const rec: Recorded = { method: init.method, url, headers: init.headers, body: init.body };
    this.requests.push(rec);
    if (this.failNext !== null) {
      const status = this.failNext;
      this.failNext = null;
      return Promise.resolve({ status, headers: { get: () => null }, text: () => Promise.resolve('{"error":"unavailable"}') });
    }
    for (const [m, re, h] of this.routes) {
      const match = m === init.method ? re.exec(url) : null;
      if (match) {
        const res = h(rec, match);
        return Promise.resolve({ status: res.status ?? 200, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(res.body)) });
      }
    }
    return Promise.resolve({ status: 404, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify({ error: `no fake route for ${init.method} ${url}` })) });
  };

  last(method: string, pattern: RegExp): Recorded | undefined {
    return [...this.requests].reverse().find((r) => r.method === method && pattern.test(r.url));
  }
}

// ── Webhook signing, as each provider does it ─────────────────────────────────────
export function stripeSignature(body: string, secret = SECRETS.stripe.webhookSecret, at = Math.floor(Date.now() / 1000)): string {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

export function pagarmeSignature(body: string, secret = SECRETS.pagarme.webhookSecret): string {
  return `sha1=${createHmac('sha1', secret).update(body).digest('hex')}`;
}

export function mercadoPagoSignature(dataId: string, requestId: string, secret = SECRETS.mercadopago.webhookSecret, ts = Math.floor(Date.now() / 1000)): string {
  return `ts=${ts},v1=${createHmac('sha256', secret).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex')}`;
}

export function stripeEvent(type: string, object: Obj, extra: Obj = {}): string {
  return JSON.stringify({ id: `evt_${Math.random().toString(36).slice(2)}`, object: 'event', type, created: Math.floor(Date.now() / 1000), data: { object }, ...extra });
}
