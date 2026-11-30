import { createHash } from 'node:crypto';
import { fromDecimal, header, providerFailure, providerRequest, safeEqual, toDecimalNumber, webhookInvalid, type FetchLike } from './http';
import type {
  AccountContext,
  AccountResult,
  AccountSnapshot,
  ChargeResult,
  ChargeSnapshot,
  ChargeStatus,
  CreateAccountInput,
  CreateChargeInput,
  CreateSubscriptionInput,
  NormalizedEvent,
  PartyInfo,
  PaymentGateway,
  PayoutInput,
  PayoutResult,
  RefundInput,
  RefundStatus,
  SubscriptionResult,
  VerifiedEvent,
} from './types';

export interface AsaasConfig {
  readonly apiKey: string;
  /** The token Asaas sends in `asaas-access-token` on every webhook (set on the platform and on every sub-account). */
  readonly webhookToken: string;
  readonly environment: 'sandbox' | 'production';
  /** Public URL of our webhook endpoint (registered on each clinic sub-account). */
  readonly webhookUrl?: string | null;
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const BRL = 'BRL';

/** Calendar date in Brazil (Asaas due dates are local dates). */
function brDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const parseDate = (v: unknown): Date | null => (str(v) ? new Date(`${String(v).slice(0, 10)}T12:00:00-03:00`) : null);

const PAYMENT_EVENTS = [
  'PAYMENT_CREATED',
  'PAYMENT_UPDATED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'PAYMENT_DELETED',
  'PAYMENT_RESTORED',
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_REFUND_IN_PROGRESS',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
  'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
  'PAYMENT_REPROVED_BY_RISK_ANALYSIS',
  'TRANSFER_DONE',
  'TRANSFER_FAILED',
  'TRANSFER_CANCELLED',
];

/** Asaas (Brazil): customers, charges (Pix, boleto, card in installments), subscriptions, sub-accounts, split, Pix transfers. */
export class AsaasGateway implements PaymentGateway {
  readonly id = 'asaas' as const;
  private readonly base: string;

  constructor(
    private readonly config: AsaasConfig | null,
    private readonly fetchFn: FetchLike,
  ) {
    this.base = config?.environment === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
  }

  configured(): boolean {
    return Boolean(this.config?.apiKey && this.config.webhookToken);
  }

  /** Connected (sub-account) calls use the sub-account's own API key. */
  private keyFor(account: AccountContext): string {
    if (account.kind === 'connected') {
      const k = account.credentials?.apiKey;
      if (!k) throw new Error('asaas sub-account without API key');
      return k;
    }
    if (!this.config) throw new Error('asaas is not configured');
    return this.config.apiKey;
  }

  private async call<T>(account: AccountContext, method: 'GET' | 'POST' | 'DELETE', path: string, json?: unknown): Promise<T> {
    try {
      return await providerRequest<T>(this.fetchFn, 'asaas', {
        method,
        url: `${this.base}${path}`,
        headers: { access_token: this.keyFor(account), 'user-agent': 'altera-payments/1' },
        json,
      });
    } catch (error) {
      return providerFailure(error, 'asaas');
    }
  }

  private async customer(account: AccountContext, payer: PartyInfo, reference: string): Promise<string> {
    if (payer.customerRef) return payer.customerRef;
    if (payer.taxId) {
      const found = await this.call<{ data?: Obj[] }>(account, 'GET', `/customers?cpfCnpj=${encodeURIComponent(payer.taxId)}&limit=1`);
      const first = found.data?.[0];
      if (first?.id) return String(first.id);
    }
    const c = await this.call<Obj>(account, 'POST', '/customers', {
      name: payer.name,
      ...(payer.taxId ? { cpfCnpj: payer.taxId } : {}),
      ...(payer.email ? { email: payer.email } : {}),
      ...(payer.phone?.startsWith('+55') ? { mobilePhone: payer.phone.slice(3) } : {}),
      externalReference: reference,
      notificationDisabled: true,
    });
    return String(c.id);
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    if (input.currency !== BRL) throw new Error('asaas charges in BRL only');
    const value = toDecimalNumber(input.amountCents, BRL);
    const billingType = input.methods.length === 1 ? ({ pix: 'PIX', boleto: 'BOLETO', card: 'CREDIT_CARD' } as Record<string, string>)[input.methods[0] as string] ?? 'UNDEFINED' : 'UNDEFINED';
    // Without the payer's CPF/CNPJ, a payment link lets the payer fill in their own data on Asaas's page.
    if (!input.payer?.taxId) {
      const link = await this.call<Obj>(input.account, 'POST', '/paymentLinks', {
        name: input.description.slice(0, 100),
        description: input.description.slice(0, 500),
        billingType,
        chargeType: input.maxInstallments > 1 ? 'INSTALLMENT' : 'DETACHED',
        ...(input.maxInstallments > 1 ? { maxInstallmentCount: input.maxInstallments } : {}),
        value,
        dueDateLimitDays: Math.max(1, Math.ceil((input.expiresAt.getTime() - Date.now()) / 86_400_000)),
        endDate: brDate(input.expiresAt),
        externalReference: input.reference,
        notificationEnabled: false,
        callback: { successUrl: input.urls.successUrl, autoRedirect: true },
      });
      return { providerChargeRef: String(link.id), providerCheckoutRef: String(link.id), status: 'pending', checkoutUrl: str(link.url) };
    }
    const customer = await this.customer(input.account, input.payer, input.reference);
    const p = await this.call<Obj>(input.account, 'POST', '/payments', {
      customer,
      billingType,
      value,
      dueDate: brDate(input.expiresAt),
      description: input.description.slice(0, 500),
      externalReference: input.reference,
      ...(input.maxInstallments > 1 && billingType === 'CREDIT_CARD' ? { installmentCount: input.maxInstallments, totalValue: value } : {}),
      callback: { successUrl: input.urls.successUrl, autoRedirect: true },
    });
    let pix: ChargeResult['pix'] = null;
    if (input.methods.includes('pix')) {
      const qr = await this.call<Obj>(input.account, 'GET', `/payments/${encodeURIComponent(String(p.id))}/pixQrCode`);
      if (str(qr.payload)) pix = { copyPaste: String(qr.payload), qrImageUrl: null, expiresAt: str(qr.expirationDate) ? new Date(String(qr.expirationDate).replace(' ', 'T') + '-03:00') : null };
    }
    return {
      providerChargeRef: String(p.id),
      status: 'pending',
      checkoutUrl: str(p.invoiceUrl),
      pix,
      boleto: str(p.bankSlipUrl) ? { url: String(p.bankSlipUrl), barcode: str(p.nossoNumero) } : null,
    };
  }

  async getCharge(account: AccountContext, ref: string): Promise<ChargeSnapshot> {
    if (ref.startsWith('pay_')) {
      const p = await this.call<Obj>(account, 'GET', `/payments/${encodeURIComponent(ref)}`);
      return paymentSnapshot(p);
    }
    // A payment link: the payment made through it is its first payment.
    const list = await this.call<{ data?: Obj[] }>(account, 'GET', `/payments?paymentLink=${encodeURIComponent(ref)}&limit=1`);
    const first = list.data?.[0];
    if (first) return paymentSnapshot(first);
    const link = await this.call<Obj>(account, 'GET', `/paymentLinks/${encodeURIComponent(ref)}`);
    return { providerChargeRef: ref, status: link.deleted === true || link.active === false ? 'canceled' : 'pending', amountCents: fromDecimal(link.value as number, BRL), refundedCents: 0, currency: BRL, reference: str(link.externalReference) };
  }

  async cancelCharge(account: AccountContext, ref: string): Promise<void> {
    await this.call(account, 'DELETE', ref.startsWith('pay_') ? `/payments/${encodeURIComponent(ref)}` : `/paymentLinks/${encodeURIComponent(ref)}`);
  }

  async refund(input: RefundInput): Promise<{ providerRefundRef: string; status: RefundStatus }> {
    const p = await this.call<Obj>(input.account, 'POST', `/payments/${encodeURIComponent(input.providerChargeRef)}/refund`, {
      value: toDecimalNumber(input.amountCents, BRL),
      description: input.reason.slice(0, 500),
    });
    const refunds = (p.refunds as Obj[] | undefined) ?? [];
    const last = refunds[refunds.length - 1];
    const refundStatus: RefundStatus =
      p.status === 'REFUNDED' || last?.status === 'DONE' ? 'succeeded' : last?.status === 'CANCELLED' ? 'canceled' : last?.status === 'FAILED' ? 'failed' : 'pending';
    return { providerRefundRef: str(last?.id) ?? `${input.providerChargeRef}:${input.idempotencyKey}`, status: refundStatus };
  }

  async createSubscription(input: CreateSubscriptionInput): Promise<SubscriptionResult> {
    const customer = await this.customer(input.account, input.customer, input.reference);
    const s = await this.call<Obj>(input.account, 'POST', '/subscriptions', {
      customer,
      billingType: 'UNDEFINED',
      value: toDecimalNumber(input.amountCents, BRL),
      nextDueDate: brDate(input.firstChargeAt),
      cycle: input.interval === 'year' ? 'YEARLY' : 'MONTHLY',
      description: input.description.slice(0, 500),
      externalReference: input.reference,
    });
    return { providerSubscriptionRef: String(s.id), providerCustomerRef: customer, checkoutUrl: null };
  }

  async updateSubscriptionAmount(account: AccountContext, ref: string, amountCents: number, _currency: string, interval: 'month' | 'year'): Promise<void> {
    await this.call(account, 'POST', `/subscriptions/${encodeURIComponent(ref)}`, {
      value: toDecimalNumber(amountCents, BRL),
      cycle: interval === 'year' ? 'YEARLY' : 'MONTHLY',
      updatePendingPayments: true,
    });
  }

  async cancelSubscription(account: AccountContext, ref: string): Promise<void> {
    await this.call(account, 'DELETE', `/subscriptions/${encodeURIComponent(ref)}`);
  }

  async createConnectedAccount(input: CreateAccountInput): Promise<AccountResult> {
    const b = input.business;
    const a = input.business.address;
    const created = await this.call<Obj>({ kind: 'platform' }, 'POST', '/accounts', {
      name: b.legalName ?? b.name,
      email: b.email,
      cpfCnpj: b.taxId,
      ...(b.taxIdType === 'br.cnpj' ? { companyType: 'LIMITED' } : {}),
      mobilePhone: b.phone?.startsWith('+55') ? b.phone.slice(3) : undefined,
      incomeValue: 10_000,
      address: a?.line1 ?? undefined,
      addressNumber: a?.line1?.match(/\d+/)?.[0] ?? 'S/N',
      complement: a?.line2 ?? undefined,
      province: a?.district ?? undefined,
      postalCode: a?.postalCode?.replace(/\D/g, '') ?? undefined,
      ...(this.config?.webhookUrl
        ? {
            webhooks: [
              {
                name: 'altera',
                url: this.config.webhookUrl,
                email: b.email,
                sendType: 'SEQUENTIALLY',
                interrupted: false,
                enabled: true,
                apiVersion: 3,
                authToken: this.config.webhookToken,
                events: PAYMENT_EVENTS,
              },
            ],
          }
        : {}),
    });
    const credentials = { apiKey: String(created.apiKey) };
    let onboardingUrl: string | null = null;
    try {
      onboardingUrl = (await this.onboardingLink({ kind: 'connected', accountRef: String(created.id), credentials })).url;
    } catch {
      onboardingUrl = null;
    }
    return { accountRef: String(created.id), walletRef: str(created.walletId), credentials, status: 'onboarding', onboardingUrl };
  }

  async onboardingLink(account: AccountContext): Promise<{ url: string }> {
    const docs = await this.call<{ data?: Obj[] }>(account, 'GET', '/myAccount/documents');
    const pending = (docs.data ?? []).find((d) => str(d.onboardingUrl) && d.status !== 'APPROVED');
    if (!pending) throw new Error('no pending documents');
    return { url: String(pending.onboardingUrl) };
  }

  async getConnectedAccount(account: AccountContext): Promise<AccountSnapshot> {
    const s = await this.call<Obj>(account, 'GET', '/myAccount/status');
    const parts = ['commercialInfo', 'bankAccountInfo', 'documentation', 'general'] as const;
    const requirements = parts.filter((p) => s[p] !== 'APPROVED').map((p) => `${p}:${String(s[p] ?? 'PENDING').toLowerCase()}`);
    const general = String(s.general ?? 'PENDING');
    const status = general === 'APPROVED' ? 'active' : general === 'REJECTED' ? 'rejected' : general === 'AWAITING_APPROVAL' ? 'restricted' : 'onboarding';
    return { status, chargesEnabled: general === 'APPROVED', payoutsEnabled: general === 'APPROVED' && s.bankAccountInfo === 'APPROVED', requirements };
  }

  async createPayout(input: PayoutInput): Promise<PayoutResult> {
    if (input.destination.kind !== 'pix') throw new Error('asaas pays out by Pix');
    const keyType = { cpf: 'CPF', cnpj: 'CNPJ', email: 'EMAIL', phone: 'PHONE', random: 'EVP' }[input.destination.keyType];
    const t = await this.call<Obj>(input.account, 'POST', '/transfers', {
      value: toDecimalNumber(input.amountCents, BRL),
      operationType: 'PIX',
      pixAddressKey: input.destination.key,
      pixAddressKeyType: keyType,
      description: input.description.slice(0, 140),
      externalReference: input.reference,
    });
    return { providerPayoutRef: String(t.id), status: transferStatus(t.status), failureReason: str(t.failReason) };
  }

  verifyWebhook(rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>): VerifiedEvent {
    const token = header(headers, 'asaas-access-token');
    if (!this.config || !token || !safeEqual(token, this.config.webhookToken)) throw webhookInvalid('asaas', 'token');
    let body: Obj;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as Obj;
    } catch {
      throw webhookInvalid('asaas', 'body');
    }
    const type = str(body.event);
    if (!type) throw webhookInvalid('asaas', 'body');
    const eventRef = str(body.id) ?? createHash('sha256').update(rawBody).digest('hex');
    return { provider: 'asaas', eventRef, type, accountRef: str(obj(body.accountStatus).id), payload: body };
  }

  normalizeEvent(event: VerifiedEvent): NormalizedEvent[] {
    const body = obj(event.payload);
    if (event.type.startsWith('TRANSFER_')) {
      const t = obj(body.transfer);
      if (!str(t.id)) return [{ kind: 'ignored', reason: 'transfer without id' }];
      return [{ kind: 'payout', providerPayoutRef: String(t.id), status: transferStatus(t.status), amountCents: fromDecimal(t.value as number, BRL), currency: BRL, failureReason: str(t.failReason), incoming: false }];
    }
    if (event.type.startsWith('ACCOUNT_STATUS_')) {
      return event.accountRef ? [{ kind: 'account', accountRef: event.accountRef }] : [{ kind: 'ignored', reason: 'account status without id' }];
    }
    if (!event.type.startsWith('PAYMENT_')) return [{ kind: 'ignored', reason: event.type }];
    const p = obj(body.payment);
    if (!str(p.id)) return [{ kind: 'ignored', reason: 'payment without id' }];
    const snap = paymentSnapshot(p, event.type);
    const out: NormalizedEvent[] = [];
    if (str(p.subscription)) {
      out.push({
        kind: 'subscription_invoice',
        providerSubscriptionRef: String(p.subscription),
        providerInvoiceRef: String(p.id),
        status:
          snap.status === 'paid'
            ? 'paid'
            : snap.status === 'refunded'
              ? 'refunded'
              : snap.status === 'canceled'
                ? 'void'
                : event.type === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' || event.type === 'PAYMENT_REPROVED_BY_RISK_ANALYSIS'
                  ? 'failed'
                  : 'open',
        amountCents: snap.amountCents,
        currency: BRL,
        dueAt: parseDate(p.dueDate),
        paidAt: snap.paidAt ?? null,
        hostedUrl: str(p.invoiceUrl),
        attempt: null,
        failureReason: event.type === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' ? 'card_refused' : event.type === 'PAYMENT_OVERDUE' ? 'overdue' : null,
      });
    } else {
      out.push({ kind: 'charge', providerChargeRef: String(p.id), reference: str(p.externalReference), snapshot: snap, providerCheckoutRef: str(p.paymentLink) });
    }
    if (event.type === 'PAYMENT_REFUNDED' || event.type === 'PAYMENT_PARTIALLY_REFUNDED') {
      out.push({ kind: 'refund', providerChargeRef: String(p.id), providerRefundRef: null, status: 'succeeded', amountCents: snap.refundedCents || null });
    }
    if (event.type === 'PAYMENT_CHARGEBACK_REQUESTED' || event.type === 'PAYMENT_CHARGEBACK_DISPUTE' || event.type === 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL') {
      const cb = obj(p.chargeback);
      out.push({
        kind: 'dispute',
        providerChargeRef: String(p.id),
        providerDisputeRef: `${String(p.id)}:chargeback`,
        status: event.type === 'PAYMENT_CHARGEBACK_REQUESTED' ? 'needs_response' : event.type === 'PAYMENT_CHARGEBACK_DISPUTE' ? 'under_review' : 'won',
        amountCents: snap.amountCents,
        currency: BRL,
        reason: str(cb.reason),
        evidenceDueBy: null,
      });
    }
    return out;
  }
}

function paymentStatus(s: unknown, eventType?: string): ChargeStatus {
  if (eventType === 'PAYMENT_DELETED') return 'canceled';
  if (eventType === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' || eventType === 'PAYMENT_REPROVED_BY_RISK_ANALYSIS') return 'failed';
  switch (s) {
    case 'CONFIRMED':
    case 'RECEIVED':
    case 'RECEIVED_IN_CASH':
    case 'DUNNING_RECEIVED':
    case 'REFUND_REQUESTED':
    case 'REFUND_IN_PROGRESS':
      return 'paid';
    case 'REFUNDED':
      return 'refunded';
    case 'OVERDUE':
      return 'expired';
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'disputed';
    case 'AWAITING_RISK_ANALYSIS':
      return 'processing';
    default:
      return 'pending';
  }
}

function paymentSnapshot(p: Obj, eventType?: string): ChargeSnapshot {
  const status = p.deleted === true ? 'canceled' : paymentStatus(p.status, eventType);
  const amount = fromDecimal(p.value as number, BRL);
  const refunds = ((p.refunds as Obj[] | undefined) ?? []).filter((r) => r.status === 'DONE');
  const refunded = status === 'refunded' ? amount : refunds.reduce((n, r) => n + fromDecimal(r.value as number, BRL), 0);
  const billing = String(p.billingType ?? '');
  return {
    providerChargeRef: String(p.id),
    status: status === 'paid' && refunded > 0 ? 'partially_refunded' : status,
    amountCents: amount,
    refundedCents: refunded,
    currency: BRL,
    paidAt: parseDate(p.clientPaymentDate ?? p.paymentDate ?? p.confirmedDate),
    method: billing === 'PIX' ? 'pix' : billing === 'BOLETO' ? 'boleto' : billing === 'CREDIT_CARD' ? 'card' : null,
    installments: typeof p.installmentNumber === 'number' ? p.installmentNumber : null,
    feeCents: p.netValue !== undefined && p.netValue !== null ? amount - fromDecimal(p.netValue as number, BRL) : null,
    reference: str(p.externalReference),
  };
}

function transferStatus(s: unknown): PayoutResult['status'] {
  return s === 'DONE' ? 'paid' : s === 'FAILED' ? 'failed' : s === 'CANCELLED' ? 'canceled' : 'processing';
}
