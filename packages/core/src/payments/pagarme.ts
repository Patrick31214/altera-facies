import { createHash, createHmac } from 'node:crypto';
import { header, providerFailure, providerRequest, safeEqual, webhookInvalid, type FetchLike } from './http';
import type {
  AccountContext,
  AccountResult,
  AccountSnapshot,
  ChargeResult,
  ChargeSnapshot,
  ChargeStatus,
  CreateAccountInput,
  CreateChargeInput,
  NormalizedEvent,
  PaymentGateway,
  RefundInput,
  RefundStatus,
  VerifiedEvent,
} from './types';

export interface PagarmeConfig {
  readonly secretKey: string;
  /** Secret for X-Hub-Signature (defaults to the secret key, as Pagar.me signs with it). */
  readonly webhookSecret?: string | null;
  /** The platform's own recipient (receives the platform fee in splits). */
  readonly platformRecipientId?: string | null;
}

/** What Pagar.me needs beyond the business data to open a recipient (collected by the onboarding form). */
export interface PagarmeRecipientExtra {
  readonly bankAccount: {
    readonly holderName: string;
    readonly holderDocument: string;
    readonly bank: string;
    readonly branchNumber: string;
    readonly branchCheckDigit?: string | null;
    readonly accountNumber: string;
    readonly accountCheckDigit: string;
    readonly type: 'checking' | 'savings';
  };
  readonly representative: { readonly name: string; readonly document: string; readonly email: string; readonly birthdate: string; readonly monthlyIncome: number; readonly occupation: string; readonly phone: string };
  readonly annualRevenue: number;
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});

function phoneParts(e164: string | null | undefined) {
  const m = /^\+(\d{2})(\d{2})(\d{8,9})$/.exec(e164 ?? '');
  return m ? { country_code: m[1], area_code: m[2], number: m[3] } : null;
}

/** Pagar.me v5 (Brazil): orders with the hosted checkout, split to clinic recipients, refunds, recipients with KYC. */
export class PagarmeGateway implements PaymentGateway {
  readonly id = 'pagarme' as const;
  private readonly base = 'https://api.pagar.me/core/v5';

  constructor(
    private readonly config: PagarmeConfig | null,
    private readonly fetchFn: FetchLike,
  ) {}

  configured(): boolean {
    return Boolean(this.config?.secretKey);
  }

  private async call<T>(method: 'GET' | 'POST' | 'DELETE' | 'PATCH', path: string, json?: unknown, idempotencyKey?: string): Promise<T> {
    if (!this.config) throw new Error('pagarme is not configured');
    try {
      return await providerRequest<T>(this.fetchFn, 'pagarme', {
        method,
        url: `${this.base}${path}`,
        headers: { authorization: `Basic ${Buffer.from(`${this.config.secretKey}:`).toString('base64')}`, ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        json,
      });
    } catch (error) {
      return providerFailure(error, 'pagarme');
    }
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    if (input.currency !== 'BRL') throw new Error('pagarme charges in BRL only');
    if (input.account.kind !== 'connected' || !input.account.accountRef) throw new Error('pagarme charges go to a clinic recipient');
    const fee = input.applicationFeeCents ?? 0;
    const platform = this.config?.platformRecipientId;
    const split =
      fee > 0 && platform
        ? [
            { amount: input.amountCents - fee, recipient_id: input.account.accountRef, type: 'flat', options: { charge_processing_fee: true, charge_remainder_fee: true, liable: true } },
            { amount: fee, recipient_id: platform, type: 'flat', options: { charge_processing_fee: false, charge_remainder_fee: false, liable: false } },
          ]
        : [{ amount: 100, recipient_id: input.account.accountRef, type: 'percentage', options: { charge_processing_fee: true, charge_remainder_fee: true, liable: true } }];
    const minutes = Math.max(30, Math.ceil((input.expiresAt.getTime() - Date.now()) / 60_000));
    const accepted = input.methods.map((m) => (m === 'card' ? 'credit_card' : m)).filter((m) => m === 'credit_card' || m === 'pix' || m === 'boleto');
    const doc = input.payer?.taxId ?? null;
    const phone = phoneParts(input.payer?.phone);
    const order = await this.call<Obj>(
      'POST',
      '/orders',
      {
        code: input.reference,
        closed: true,
        items: [{ amount: input.amountCents, description: input.description.slice(0, 256), quantity: 1, code: input.reference }],
        customer: {
          name: input.payer?.name ?? input.description.slice(0, 64),
          ...(input.payer?.email ? { email: input.payer.email } : {}),
          ...(doc ? { document: doc, type: doc.length === 14 ? 'company' : 'individual', document_type: doc.length === 14 ? 'CNPJ' : 'CPF' } : { type: 'individual' }),
          ...(phone ? { phones: { mobile_phone: phone } } : {}),
        },
        payments: [
          {
            payment_method: 'checkout',
            amount: input.amountCents,
            checkout: {
              expires_in: Math.min(minutes, 60 * 24 * 30),
              accepted_payment_methods: accepted.length ? accepted : ['credit_card'],
              success_url: input.urls.successUrl,
              customer_editable: true,
              skip_checkout_success_page: true,
              ...(accepted.includes('credit_card')
                ? { credit_card: { installments: Array.from({ length: Math.max(1, input.maxInstallments) }, (_, i) => ({ number: i + 1, total: input.amountCents })) } }
                : {}),
              ...(accepted.includes('pix') ? { pix: { expires_in: Math.min(minutes * 60, 7 * 86_400) } } : {}),
              ...(accepted.includes('boleto') ? { boleto: { due_at: input.expiresAt.toISOString(), instructions: input.description.slice(0, 256) } } : {}),
            },
            split,
          },
        ],
        metadata: { af_reference: input.reference },
      },
      input.idempotencyKey,
    );
    const checkout = obj((order.checkouts as unknown[] | undefined)?.[0]);
    return { providerChargeRef: String(order.id), providerCheckoutRef: str(checkout.id), status: 'pending', checkoutUrl: str(checkout.payment_url) };
  }

  async getCharge(_account: AccountContext, ref: string): Promise<ChargeSnapshot> {
    const order = await this.call<Obj>('GET', `/orders/${encodeURIComponent(ref)}`);
    return orderSnapshot(order);
  }

  async cancelCharge(_account: AccountContext, ref: string): Promise<void> {
    const order = await this.call<Obj>('GET', `/orders/${encodeURIComponent(ref)}`);
    const charges = (order.charges as Obj[] | undefined) ?? [];
    for (const c of charges) if (c.status === 'pending') await this.call('DELETE', `/charges/${encodeURIComponent(String(c.id))}`);
    if (order.status === 'pending') await this.call('PATCH', `/orders/${encodeURIComponent(ref)}/closed`, { status: 'canceled' });
  }

  async refund(input: RefundInput): Promise<{ providerRefundRef: string; status: RefundStatus }> {
    const order = await this.call<Obj>('GET', `/orders/${encodeURIComponent(input.providerChargeRef)}`);
    const charge = ((order.charges as Obj[] | undefined) ?? []).find((c) => c.status === 'paid' || c.status === 'overpaid');
    if (!charge) throw new Error('pagarme order has no paid charge');
    const r = await this.call<Obj>('DELETE', `/charges/${encodeURIComponent(String(charge.id))}`, { amount: input.amountCents }, input.idempotencyKey);
    const tx = obj(r.last_transaction);
    return { providerRefundRef: str(tx.id) ?? `${String(charge.id)}:${input.idempotencyKey}`, status: r.status === 'canceled' || r.status === 'refunded' || tx.status === 'refunded' ? 'succeeded' : 'pending' };
  }

  async createConnectedAccount(input: CreateAccountInput & { extra?: PagarmeRecipientExtra }): Promise<AccountResult> {
    const x = input.extra;
    if (!x) throw new Error('pagarme recipients need bank account and representative data');
    const b = input.business;
    const a = b.address;
    const phone = phoneParts(b.phone);
    const address = {
      street: a?.line1 ?? '',
      complementary: a?.line2 ?? 'N/A',
      street_number: a?.line1?.match(/\d+/)?.[0] ?? 'S/N',
      neighborhood: a?.district ?? '',
      city: a?.city ?? '',
      state: a?.region ?? '',
      zip_code: a?.postalCode?.replace(/\D/g, '') ?? '',
      reference_point: 'N/A',
    };
    const rep = phoneParts(x.representative.phone);
    const r = await this.call<Obj>(
      'POST',
      '/recipients',
      {
        code: input.reference,
        register_information: {
          type: 'corporation',
          document: b.taxId,
          company_name: b.legalName ?? b.name,
          trading_name: b.name,
          email: b.email,
          annual_revenue: x.annualRevenue,
          main_address: address,
          phone_numbers: phone ? [{ ddd: phone.area_code, number: phone.number, type: 'mobile' }] : [],
          managing_partners: [
            {
              name: x.representative.name,
              email: x.representative.email,
              document: x.representative.document,
              type: 'individual',
              birthdate: x.representative.birthdate,
              monthly_income: x.representative.monthlyIncome,
              professional_occupation: x.representative.occupation,
              self_declared_legal_representative: true,
              address,
              phone_numbers: rep ? [{ ddd: rep.area_code, number: rep.number, type: 'mobile' }] : [],
            },
          ],
        },
        default_bank_account: {
          holder_name: x.bankAccount.holderName,
          holder_type: 'company',
          holder_document: x.bankAccount.holderDocument,
          bank: x.bankAccount.bank,
          branch_number: x.bankAccount.branchNumber,
          branch_check_digit: x.bankAccount.branchCheckDigit ?? undefined,
          account_number: x.bankAccount.accountNumber,
          account_check_digit: x.bankAccount.accountCheckDigit,
          type: x.bankAccount.type,
        },
        transfer_settings: { transfer_enabled: true, transfer_interval: 'Daily', transfer_day: 0 },
      },
      input.idempotencyKey,
    );
    let onboardingUrl: string | null = null;
    try {
      onboardingUrl = (await this.onboardingLink({ kind: 'connected', accountRef: String(r.id) })).url;
    } catch {
      onboardingUrl = null;
    }
    return { accountRef: String(r.id), status: 'onboarding', onboardingUrl };
  }

  async onboardingLink(account: AccountContext): Promise<{ url: string }> {
    const l = await this.call<Obj>('POST', `/recipients/${encodeURIComponent(String(account.accountRef))}/kyc_link`);
    return { url: String(l.url) };
  }

  async getConnectedAccount(account: AccountContext): Promise<AccountSnapshot> {
    const r = await this.call<Obj>('GET', `/recipients/${encodeURIComponent(String(account.accountRef))}`);
    const s = String(r.status);
    const kyc = String(obj(r.kyc_details).status ?? 'pending');
    const status = s === 'active' ? 'active' : s === 'refused' || kyc === 'denied' ? 'rejected' : s === 'suspended' || s === 'blocked' || s === 'inactive' ? 'restricted' : 'onboarding';
    return { status, chargesEnabled: s === 'active', payoutsEnabled: s === 'active', requirements: status === 'active' ? [] : [`recipient:${s}`, `kyc:${kyc}`] };
  }

  verifyWebhook(rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>): VerifiedEvent {
    const secret = this.config?.webhookSecret ?? this.config?.secretKey;
    const sig = header(headers, 'x-hub-signature');
    if (!secret || !sig) throw webhookInvalid('pagarme', 'missing_signature');
    const expected = `sha1=${createHmac('sha1', secret).update(rawBody).digest('hex')}`;
    if (!safeEqual(sig.trim(), expected)) throw webhookInvalid('pagarme', 'signature');
    let body: Obj;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as Obj;
    } catch {
      throw webhookInvalid('pagarme', 'body');
    }
    const type = str(body.type);
    if (!type) throw webhookInvalid('pagarme', 'body');
    return { provider: 'pagarme', eventRef: str(body.id) ?? createHash('sha256').update(rawBody).digest('hex'), type, accountRef: null, payload: body };
  }

  normalizeEvent(event: VerifiedEvent): NormalizedEvent[] {
    const data = obj(obj(event.payload).data);
    if (event.type.startsWith('recipient.')) return str(data.id) ? [{ kind: 'account', accountRef: String(data.id) }] : [{ kind: 'ignored', reason: event.type }];
    // Order and charge events are confirmed against the API (the order is re-read before any change).
    const orderRef = event.type.startsWith('order.') ? str(data.id) : str(obj(data.order).id);
    if (!orderRef) return [{ kind: 'ignored', reason: event.type }];
    const out: NormalizedEvent[] = [{ kind: 'charge', providerChargeRef: orderRef, reference: str(data.code) ?? str(obj(data.order).code), snapshot: null }];
    if (event.type === 'charge.chargedback') {
      out.push({ kind: 'dispute', providerChargeRef: orderRef, providerDisputeRef: `${String(data.id)}:chargeback`, status: 'lost', amountCents: num(data.amount), currency: 'BRL', reason: 'chargeback', evidenceDueBy: null });
    }
    if (event.type === 'charge.refunded' || event.type === 'charge.partial_canceled') {
      out.push({ kind: 'refund', providerChargeRef: orderRef, providerRefundRef: str(obj(data.last_transaction).id), status: 'succeeded', amountCents: num(data.canceled_amount) });
    }
    return out;
  }
}

function orderSnapshot(order: Obj): ChargeSnapshot {
  const charges = (order.charges as Obj[] | undefined) ?? [];
  const charge = charges.find((c) => c.status !== 'failed') ?? charges[0] ?? {};
  const amount = num(order.amount) ?? num(charge.amount) ?? 0;
  const canceled = num(charge.canceled_amount) ?? 0;
  let status: ChargeStatus;
  switch (charge.status ?? order.status) {
    case 'paid':
    case 'overpaid':
      status = canceled > 0 ? (canceled >= amount ? 'refunded' : 'partially_refunded') : 'paid';
      break;
    case 'canceled':
      status = num(charge.paid_amount) ? 'refunded' : 'canceled';
      break;
    case 'failed':
      status = 'failed';
      break;
    case 'chargedback':
      status = 'disputed';
      break;
    case 'processing':
      status = 'processing';
      break;
    default:
      status = order.status === 'canceled' ? 'canceled' : order.status === 'failed' ? 'failed' : 'pending';
  }
  const method = str(charge.payment_method);
  const tx = obj(charge.last_transaction);
  return {
    providerChargeRef: String(order.id),
    status,
    amountCents: amount,
    refundedCents: status === 'refunded' ? amount : canceled,
    currency: String(order.currency ?? 'BRL').toUpperCase(),
    paidAt: str(charge.paid_at) ? new Date(String(charge.paid_at)) : null,
    method: method === 'credit_card' ? 'card' : method === 'pix' ? 'pix' : method === 'boleto' ? 'boleto' : null,
    installments: num(tx.installments),
    feeCents: null,
    reference: str(order.code),
  };
}
