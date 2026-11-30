import { createHmac } from 'node:crypto';
import { fromDecimal, header, providerFailure, providerRequest, safeEqual, toDecimalNumber, webhookInvalid, type FetchLike } from './http';
import type {
  AccountContext,
  AccountResult,
  AccountSnapshot,
  ChargeResult,
  ChargeSnapshot,
  ChargeStatus,
  CreateChargeInput,
  NormalizedEvent,
  PaymentGateway,
  RefundInput,
  RefundStatus,
  VerifiedEvent,
} from './types';

export interface MercadoPagoConfig {
  /** The platform application's OAuth client (sellers connect their accounts to it). */
  readonly clientId: string;
  readonly clientSecret: string;
  /** Secret of the webhook signature (x-signature). */
  readonly webhookSecret: string;
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});

const AUTH_DOMAIN: Record<string, string> = {
  AR: 'auth.mercadopago.com.ar',
  BR: 'auth.mercadopago.com.br',
  CL: 'auth.mercadopago.cl',
  CO: 'auth.mercadopago.com.co',
  MX: 'auth.mercadopago.com.mx',
  PE: 'auth.mercadopago.com.pe',
  UY: 'auth.mercadopago.com.uy',
};

/**
 * Before a payment exists, a charge is a Checkout Pro preference: its reference is
 * "pref:<preference id>:<our reference>"; afterwards it is the payment id.
 */
const PREF = 'pref:';

/** Mercado Pago: sellers (clinics) connected by OAuth, Checkout Pro charges with the platform's marketplace fee, refunds. */
export class MercadoPagoGateway implements PaymentGateway {
  readonly id = 'mercadopago' as const;
  private readonly base = 'https://api.mercadopago.com';

  constructor(
    private readonly config: MercadoPagoConfig | null,
    private readonly fetchFn: FetchLike,
  ) {}

  configured(): boolean {
    return Boolean(this.config?.clientId && this.config.clientSecret && this.config.webhookSecret);
  }

  private token(account: AccountContext): string {
    const t = account.credentials?.accessToken;
    if (account.kind !== 'connected' || !t) throw new Error('mercadopago calls run with the seller’s access token');
    return t;
  }

  private async call<T>(method: 'GET' | 'POST' | 'PUT', path: string, opts: { account?: AccountContext; json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
    try {
      return await providerRequest<T>(this.fetchFn, 'mercadopago', {
        method,
        url: `${this.base}${path}`,
        headers: {
          ...(opts.account ? { authorization: `Bearer ${this.token(opts.account)}` } : {}),
          ...(opts.idempotencyKey ? { 'x-idempotency-key': opts.idempotencyKey } : {}),
        },
        json: opts.json,
      });
    } catch (error) {
      return providerFailure(error, 'mercadopago');
    }
  }

  authorizeUrl(input: { countryCode: string; state: string; redirectUri: string }): string {
    if (!this.config) throw new Error('mercadopago is not configured');
    const domain = AUTH_DOMAIN[input.countryCode] ?? 'auth.mercadopago.com';
    const q = new URLSearchParams({ client_id: this.config.clientId, response_type: 'code', platform_id: 'mp', state: input.state, redirect_uri: input.redirectUri });
    return `https://${domain}/authorization?${q.toString()}`;
  }

  private tokenResult(t: Obj, now: number): AccountResult {
    return {
      accountRef: String(t.user_id),
      credentials: { accessToken: String(t.access_token), refreshToken: String(t.refresh_token ?? ''), publicKey: String(t.public_key ?? '') },
      credentialsExpiresAt: num(t.expires_in) ? new Date(now + (t.expires_in as number) * 1000) : null,
      status: 'active',
    };
  }

  async exchangeAuthorizationCode(input: { code: string; redirectUri: string }): Promise<AccountResult> {
    if (!this.config) throw new Error('mercadopago is not configured');
    const t = await this.call<Obj>('POST', '/oauth/token', {
      json: { client_id: this.config.clientId, client_secret: this.config.clientSecret, grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri },
    });
    return this.tokenResult(t, Date.now());
  }

  async refreshCredentials(account: AccountContext): Promise<AccountResult> {
    if (!this.config) throw new Error('mercadopago is not configured');
    const t = await this.call<Obj>('POST', '/oauth/token', {
      json: { client_id: this.config.clientId, client_secret: this.config.clientSecret, grant_type: 'refresh_token', refresh_token: account.credentials?.refreshToken },
    });
    return this.tokenResult(t, Date.now());
  }

  async getConnectedAccount(account: AccountContext): Promise<AccountSnapshot> {
    const me = await this.call<Obj>('GET', '/users/me', { account });
    const active = String(obj(me.status).site_status ?? 'active') === 'active';
    return { status: active ? 'active' : 'restricted', chargesEnabled: active, payoutsEnabled: active, requirements: active ? [] : ['seller:inactive'] };
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const excluded = [
      ...(input.methods.includes('card') ? [] : [{ id: 'credit_card' }]),
      ...(input.methods.includes('boleto') ? [] : [{ id: 'ticket' }]),
      ...(input.methods.includes('pix') || input.methods.includes('bank_transfer') ? [] : [{ id: 'bank_transfer' }]),
      ...(input.methods.includes('debit') ? [] : [{ id: 'debit_card' }]),
    ];
    const pref = await this.call<Obj>('POST', '/checkout/preferences', {
      account: input.account,
      idempotencyKey: input.idempotencyKey,
      json: {
        items: [{ id: input.reference, title: input.description.slice(0, 250), quantity: 1, unit_price: toDecimalNumber(input.amountCents, input.currency), currency_id: input.currency }],
        external_reference: input.reference,
        notification_url: input.urls.notificationUrl,
        back_urls: { success: input.urls.successUrl, failure: input.urls.cancelUrl, pending: input.urls.successUrl },
        auto_return: 'approved',
        expires: true,
        expiration_date_to: input.expiresAt.toISOString(),
        ...(input.applicationFeeCents ? { marketplace_fee: toDecimalNumber(input.applicationFeeCents, input.currency) } : {}),
        payment_methods: { installments: Math.max(1, input.maxInstallments), excluded_payment_types: excluded },
        ...(input.payer?.email ? { payer: { email: input.payer.email, name: input.payer.name } } : {}),
        metadata: { af_reference: input.reference },
      },
    });
    const ref = `${PREF}${String(pref.id)}:${input.reference}`;
    return { providerChargeRef: ref, providerCheckoutRef: String(pref.id), status: 'pending', checkoutUrl: str(pref.init_point) };
  }

  async getCharge(account: AccountContext, ref: string): Promise<ChargeSnapshot> {
    if (ref.startsWith(PREF)) {
      const reference = ref.split(':').slice(2).join(':');
      const r = await this.call<{ results?: Obj[] }>('GET', `/v1/payments/search?external_reference=${encodeURIComponent(reference)}&sort=date_created&criteria=desc&limit=1`, { account });
      const p = r.results?.[0];
      if (p) return paymentSnapshot(p);
      return { providerChargeRef: ref, status: 'pending', amountCents: 0, refundedCents: 0, currency: '', reference };
    }
    return paymentSnapshot(await this.call<Obj>('GET', `/v1/payments/${encodeURIComponent(ref)}`, { account }));
  }

  async cancelCharge(account: AccountContext, ref: string): Promise<void> {
    if (ref.startsWith(PREF)) {
      const prefId = ref.slice(PREF.length).split(':')[0] as string;
      await this.call('PUT', `/checkout/preferences/${encodeURIComponent(prefId)}`, { account, json: { expires: true, expiration_date_to: new Date().toISOString() } });
      return;
    }
    await this.call('PUT', `/v1/payments/${encodeURIComponent(ref)}`, { account, json: { status: 'cancelled' } });
  }

  async refund(input: RefundInput): Promise<{ providerRefundRef: string; status: RefundStatus }> {
    const r = await this.call<Obj>('POST', `/v1/payments/${encodeURIComponent(input.providerChargeRef)}/refunds`, {
      account: input.account,
      idempotencyKey: input.idempotencyKey,
      json: { amount: toDecimalNumber(input.amountCents, input.currency) },
    });
    return { providerRefundRef: String(r.id), status: r.status === 'approved' ? 'succeeded' : r.status === 'rejected' ? 'failed' : 'pending' };
  }

  verifyWebhook(rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>, now: Date): VerifiedEvent {
    const sig = header(headers, 'x-signature');
    const requestId = header(headers, 'x-request-id') ?? '';
    if (!this.config || !sig) throw webhookInvalid('mercadopago', 'missing_signature');
    let body: Obj;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as Obj;
    } catch {
      throw webhookInvalid('mercadopago', 'body');
    }
    const parts = Object.fromEntries(sig.split(',').map((p) => p.trim().split('=', 2) as [string, string]));
    const ts = parts.ts;
    const dataId = str(obj(body.data).id);
    if (!ts || !parts.v1 || !dataId) throw webhookInvalid('mercadopago', 'signature');
    const tsSeconds = Number(ts) > 1e12 ? Number(ts) / 1000 : Number(ts);
    if (!Number.isFinite(tsSeconds) || Math.abs(now.getTime() / 1000 - tsSeconds) > 300) throw webhookInvalid('mercadopago', 'timestamp');
    const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
    const manifest = `id:${id};request-id:${requestId};ts:${ts};`;
    const expected = createHmac('sha256', this.config.webhookSecret).update(manifest).digest('hex');
    if (!safeEqual(parts.v1, expected)) throw webhookInvalid('mercadopago', 'signature');
    const type = str(body.type) ?? str(body.topic) ?? 'unknown';
    return { provider: 'mercadopago', eventRef: str(body.id) ?? `${type}:${dataId}:${ts}`, type: str(body.action) ?? type, accountRef: str(body.user_id), payload: body };
  }

  normalizeEvent(event: VerifiedEvent): NormalizedEvent[] {
    const body = obj(event.payload);
    const kind = str(body.type) ?? '';
    const id = str(obj(body.data).id);
    // Payments are re-read with the seller's token before anything changes.
    if (kind === 'payment' && id) return [{ kind: 'charge', providerChargeRef: id, reference: null, snapshot: null }];
    if (kind === 'mp-connect' && event.accountRef) return [{ kind: 'account', accountRef: event.accountRef }];
    return [{ kind: 'ignored', reason: event.type }];
  }
}

function paymentSnapshot(p: Obj): ChargeSnapshot {
  const currency = String(p.currency_id ?? 'BRL');
  const amount = fromDecimal(p.transaction_amount as number, currency);
  const refunded = fromDecimal((p.transaction_amount_refunded as number | undefined) ?? 0, currency);
  let status: ChargeStatus;
  switch (p.status) {
    case 'approved':
      status = refunded > 0 ? 'partially_refunded' : 'paid';
      break;
    case 'refunded':
      status = 'refunded';
      break;
    case 'charged_back':
    case 'in_mediation':
      status = 'disputed';
      break;
    case 'rejected':
      status = 'failed';
      break;
    case 'cancelled':
      status = 'canceled';
      break;
    case 'in_process':
    case 'authorized':
      status = 'processing';
      break;
    default:
      status = 'pending';
  }
  const type = String(p.payment_type_id ?? '');
  const fees = ((p.fee_details as Obj[] | undefined) ?? []).reduce((n, f) => n + fromDecimal(f.amount as number, currency), 0);
  return {
    providerChargeRef: String(p.id),
    status,
    amountCents: amount,
    refundedCents: refunded,
    currency,
    paidAt: str(p.date_approved) ? new Date(String(p.date_approved)) : null,
    method: type === 'credit_card' ? 'card' : type === 'debit_card' ? 'debit' : type === 'ticket' ? 'boleto' : type === 'bank_transfer' && p.payment_method_id === 'pix' ? 'pix' : type === 'bank_transfer' ? 'bank_transfer' : null,
    installments: num(p.installments),
    feeCents: fees || null,
    reference: str(p.external_reference),
  };
}
