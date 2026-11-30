import { createHmac } from 'node:crypto';
import { header, providerFailure, providerRequest, safeEqual, text, webhookInvalid, type FetchLike } from './http';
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
  DisputeStatus,
  NormalizedEvent,
  PaymentGateway,
  PayoutInput,
  PayoutResult,
  RefundInput,
  RefundStatus,
  SubscriptionResult,
  VerifiedEvent,
} from './types';
import type { MethodKind } from './catalog';

export interface StripeConfig {
  readonly secretKey: string;
  /** Signing secret of the platform endpoint (whsec_…). */
  readonly webhookSecret: string;
  /** Signing secret of the Connect endpoint (events of connected accounts). */
  readonly connectWebhookSecret?: string | null;
  readonly apiBase?: string;
}

/** Pinned API version: request and event shapes do not change under us. */
export const STRIPE_API_VERSION = '2024-06-20';
const TOLERANCE_SECONDS = 300;

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const idOf = (v: unknown): string | null => str(v) ?? str(obj(v).id);
const fromUnix = (v: unknown): Date | null => (num(v) !== null ? new Date((v as number) * 1000) : null);

const METHOD_TYPES: Record<MethodKind, string | null> = { card: 'card', pix: 'pix', boleto: 'boleto', debit: null, bank_transfer: 'customer_balance' };

/** Stripe: Checkout for charges, Billing for subscriptions, Connect (Express) for clinics and partners. */
export class StripeGateway implements PaymentGateway {
  readonly id = 'stripe' as const;
  private readonly base: string;

  constructor(
    private readonly config: StripeConfig | null,
    private readonly fetchFn: FetchLike,
  ) {
    this.base = config?.apiBase ?? 'https://api.stripe.com';
  }

  configured(): boolean {
    return Boolean(this.config?.secretKey && this.config.webhookSecret);
  }

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, opts: { form?: Obj; account?: AccountContext; idempotencyKey?: string } = {}): Promise<T> {
    if (!this.config) throw new Error('stripe is not configured');
    const headers: Record<string, string> = { authorization: `Bearer ${this.config.secretKey}`, 'stripe-version': STRIPE_API_VERSION };
    if (opts.account?.kind === 'connected' && opts.account.accountRef) headers['stripe-account'] = opts.account.accountRef;
    if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
    try {
      return await providerRequest<T>(this.fetchFn, 'stripe', { method, url: `${this.base}${path}`, headers, form: opts.form as Record<string, string> | undefined });
    } catch (error) {
      return providerFailure(error, 'stripe');
    }
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const types = [...new Set(input.methods.map((m) => METHOD_TYPES[m]).filter((t): t is string => !!t && t !== 'customer_balance'))];
    // Checkout sessions live 30 minutes to 24 hours; boleto keeps its own due date.
    const now = Date.now();
    const expires = Math.min(Math.max(input.expiresAt.getTime(), now + 31 * 60_000), now + 23.5 * 3_600_000);
    const boletoDays = Math.max(1, Math.min(60, Math.ceil((input.expiresAt.getTime() - now) / 86_400_000)));
    const form: Obj = {
      mode: 'payment',
      client_reference_id: input.reference,
      success_url: input.urls.successUrl,
      cancel_url: input.urls.cancelUrl,
      expires_at: Math.floor(expires / 1000),
      line_items: [{ quantity: 1, price_data: { currency: input.currency.toLowerCase(), unit_amount: input.amountCents, product_data: { name: input.description.slice(0, 250) } } }],
      payment_method_types: types.length ? types : ['card'],
      metadata: { af_reference: input.reference },
      payment_intent_data: {
        metadata: { af_reference: input.reference },
        description: input.description.slice(0, 1000),
        ...(input.account.kind === 'connected' && input.applicationFeeCents ? { application_fee_amount: input.applicationFeeCents } : {}),
      },
      ...(input.payer?.email ? { customer_email: input.payer.email } : {}),
      ...(input.payer?.customerRef ? { customer: input.payer.customerRef } : {}),
      payment_method_options: {
        ...(types.includes('boleto') ? { boleto: { expires_after_days: boletoDays } } : {}),
        ...(types.includes('pix') ? { pix: { expires_after_seconds: Math.max(60, Math.min(86_400, Math.floor((expires - now) / 1000))) } } : {}),
        ...(input.maxInstallments > 1 && (input.countryCode === 'BR' || input.countryCode === 'MX') ? { card: { installments: { enabled: true } } } : {}),
      },
    };
    const s = await this.call<Obj>('POST', '/v1/checkout/sessions', { form, account: input.account, idempotencyKey: input.idempotencyKey });
    return { providerChargeRef: String(s.id), providerCheckoutRef: String(s.id), status: 'pending', checkoutUrl: str(s.url) };
  }

  async getCharge(account: AccountContext, ref: string): Promise<ChargeSnapshot> {
    if (ref.startsWith('cs_')) {
      const s = await this.call<Obj>('GET', `/v1/checkout/sessions/${encodeURIComponent(ref)}?expand[]=payment_intent.latest_charge`, { account });
      const pi = obj(s.payment_intent);
      if (pi.id) return snapshotFromPaymentIntent(pi);
      return {
        providerChargeRef: ref,
        status: s.status === 'expired' ? 'expired' : s.payment_status === 'paid' ? 'paid' : 'pending',
        amountCents: num(s.amount_total) ?? 0,
        refundedCents: 0,
        currency: text(s.currency).toUpperCase(),
        reference: str(s.client_reference_id),
      };
    }
    const pi = await this.call<Obj>('GET', `/v1/payment_intents/${encodeURIComponent(ref)}?expand[]=latest_charge`, { account });
    return snapshotFromPaymentIntent(pi);
  }

  async cancelCharge(account: AccountContext, ref: string): Promise<void> {
    if (ref.startsWith('cs_')) await this.call('POST', `/v1/checkout/sessions/${encodeURIComponent(ref)}/expire`, { account });
    else await this.call('POST', `/v1/payment_intents/${encodeURIComponent(ref)}/cancel`, { account });
  }

  async refund(input: RefundInput): Promise<{ providerRefundRef: string; status: RefundStatus }> {
    const r = await this.call<Obj>('POST', '/v1/refunds', {
      account: input.account,
      idempotencyKey: input.idempotencyKey,
      form: {
        payment_intent: input.providerChargeRef,
        amount: input.amountCents,
        reason: 'requested_by_customer',
        metadata: { af_reason: input.reason.slice(0, 450) },
        ...(input.account.kind === 'connected' ? { refund_application_fee: true } : {}),
      },
    });
    return { providerRefundRef: String(r.id), status: refundStatus(r.status) };
  }

  async createSubscription(input: CreateSubscriptionInput): Promise<SubscriptionResult> {
    let customer = input.customer.customerRef ?? null;
    if (!customer) {
      const c = await this.call<Obj>('POST', '/v1/customers', {
        idempotencyKey: `${input.idempotencyKey}:customer`,
        form: { name: input.customer.name, ...(input.customer.email ? { email: input.customer.email } : {}), metadata: { af_reference: input.reference } },
      });
      customer = String(c.id);
    }
    const trialEnd = Math.floor(input.firstChargeAt.getTime() / 1000);
    const s = await this.call<Obj>('POST', '/v1/checkout/sessions', {
      idempotencyKey: input.idempotencyKey,
      form: {
        mode: 'subscription',
        customer,
        client_reference_id: input.reference,
        success_url: input.urls.successUrl,
        cancel_url: input.urls.cancelUrl,
        payment_method_types: ['card'],
        line_items: [
          {
            quantity: 1,
            price_data: { currency: input.currency.toLowerCase(), unit_amount: input.amountCents, recurring: { interval: input.interval }, product_data: { name: input.description.slice(0, 250) } },
          },
        ],
        metadata: { af_reference: input.reference },
        subscription_data: {
          metadata: { af_reference: input.reference },
          // Stripe requires a trial end at least 48 hours ahead; otherwise the first charge is now.
          ...(trialEnd > Date.now() / 1000 + 2 * 86_400 ? { trial_end: trialEnd } : {}),
        },
      },
    });
    return { providerSubscriptionRef: null, providerCustomerRef: customer, checkoutUrl: str(s.url), providerCheckoutRef: String(s.id) };
  }

  async updateSubscriptionAmount(account: AccountContext, ref: string, amountCents: number, currency: string, interval: 'month' | 'year'): Promise<void> {
    const sub = await this.call<Obj>('GET', `/v1/subscriptions/${encodeURIComponent(ref)}`, { account });
    const item = obj((obj(sub.items).data as unknown[] | undefined)?.[0]);
    const product = idOf(obj(item.price).product);
    if (!item.id || !product) throw new Error('stripe subscription without item');
    await this.call('POST', `/v1/subscriptions/${encodeURIComponent(ref)}`, {
      account,
      form: {
        proration_behavior: 'none',
        items: [{ id: text(item.id), price_data: { currency: currency.toLowerCase(), unit_amount: amountCents, recurring: { interval }, product } }],
      },
    });
  }

  async cancelSubscription(account: AccountContext, ref: string): Promise<void> {
    await this.call('DELETE', `/v1/subscriptions/${encodeURIComponent(ref)}`, { account });
  }

  async setCancelAtPeriodEnd(account: AccountContext, ref: string, value: boolean): Promise<void> {
    await this.call('POST', `/v1/subscriptions/${encodeURIComponent(ref)}`, { account, form: { cancel_at_period_end: value } });
  }

  async billingPortal(customerRef: string, returnUrl: string): Promise<{ url: string }> {
    const s = await this.call<Obj>('POST', '/v1/billing_portal/sessions', { form: { customer: customerRef, return_url: returnUrl } });
    return { url: String(s.url) };
  }

  async retryInvoice(account: AccountContext, ref: string): Promise<{ status: 'paid' | 'open' | 'failed' }> {
    try {
      const inv = await this.call<Obj>('POST', `/v1/invoices/${encodeURIComponent(ref)}/pay`, { account });
      return { status: inv.status === 'paid' ? 'paid' : 'open' };
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error as { code: string }).code === 'payment_failed') return { status: 'failed' };
      throw error;
    }
  }

  async createConnectedAccount(input: CreateAccountInput): Promise<AccountResult> {
    const br = input.countryCode === 'BR';
    const a = await this.call<Obj>('POST', '/v1/accounts', {
      idempotencyKey: input.idempotencyKey,
      form: {
        country: input.countryCode,
        ...(input.business.email ? { email: input.business.email } : {}),
        business_type: 'company',
        business_profile: { name: input.business.legalName ?? input.business.name },
        controller: { fees: { payer: 'application' }, losses: { payments: 'application' }, stripe_dashboard: { type: 'express' }, requirement_collection: 'stripe' },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
          ...(br ? { boleto_payments: { requested: true }, pix_payments: { requested: true } } : {}),
        },
        metadata: { af_reference: input.reference },
      },
    });
    const link = await this.onboardingLink({ kind: 'connected', accountRef: String(a.id) }, input.urls);
    return { accountRef: String(a.id), status: 'onboarding', onboardingUrl: link.url };
  }

  async onboardingLink(account: AccountContext, urls: { returnUrl: string; refreshUrl: string }): Promise<{ url: string }> {
    const l = await this.call<Obj>('POST', '/v1/account_links', {
      form: { account: account.accountRef, return_url: urls.returnUrl, refresh_url: urls.refreshUrl, type: 'account_onboarding' },
    });
    return { url: String(l.url) };
  }

  async getConnectedAccount(account: AccountContext): Promise<AccountSnapshot> {
    const a = await this.call<Obj>('GET', `/v1/accounts/${encodeURIComponent(String(account.accountRef))}`);
    return accountSnapshot(a);
  }

  async createPayout(input: PayoutInput): Promise<PayoutResult> {
    if (input.destination.kind !== 'connected_account') throw new Error('stripe pays out to connected accounts only');
    const tr = await this.call<Obj>('POST', '/v1/transfers', {
      idempotencyKey: input.idempotencyKey,
      form: {
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        destination: input.destination.accountRef,
        description: input.description.slice(0, 350),
        transfer_group: input.reference,
        metadata: { af_reference: input.reference },
      },
    });
    // A transfer lands in the connected balance at once; Stripe pays it out to the bank on its schedule.
    return { providerPayoutRef: String(tr.id), status: tr.reversed === true ? 'failed' : 'paid' };
  }

  async submitDisputeEvidence(account: AccountContext, ref: string, text: string): Promise<void> {
    await this.call('POST', `/v1/disputes/${encodeURIComponent(ref)}`, { account, form: { evidence: { uncategorized_text: text.slice(0, 20_000) }, submit: true } });
  }

  verifyWebhook(rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>, now: Date): VerifiedEvent {
    const sig = header(headers, 'stripe-signature');
    if (!this.config || !sig) throw webhookInvalid('stripe', 'missing_signature');
    const parts = new Map<string, string[]>();
    for (const p of sig.split(',')) {
      const [k, v] = p.split('=', 2);
      if (k && v) parts.set(k.trim(), [...(parts.get(k.trim()) ?? []), v.trim()]);
    }
    const t = Number(parts.get('t')?.[0]);
    if (!Number.isFinite(t) || Math.abs(now.getTime() / 1000 - t) > TOLERANCE_SECONDS) throw webhookInvalid('stripe', 'timestamp');
    const secrets = [this.config.webhookSecret, this.config.connectWebhookSecret].filter((s): s is string => !!s);
    const signed = Buffer.concat([Buffer.from(`${t}.`), rawBody]);
    const ok = secrets.some((secret) => {
      const expected = createHmac('sha256', secret).update(signed).digest('hex');
      return (parts.get('v1') ?? []).some((v) => safeEqual(v, expected));
    });
    if (!ok) throw webhookInvalid('stripe', 'signature');
    let event: Obj;
    try {
      event = JSON.parse(rawBody.toString('utf8')) as Obj;
    } catch {
      throw webhookInvalid('stripe', 'body');
    }
    if (!str(event.id) || !str(event.type)) throw webhookInvalid('stripe', 'body');
    return { provider: 'stripe', eventRef: String(event.id), type: String(event.type), accountRef: str(event.account), payload: event };
  }

  normalizeEvent(event: VerifiedEvent): NormalizedEvent[] {
    const o = obj(obj(obj(event.payload).data).object);
    const type = event.type;
    if (type.startsWith('checkout.session.')) {
      if (o.mode === 'subscription') {
        if (type !== 'checkout.session.completed') return [{ kind: 'ignored', reason: type }];
        return [
          {
            kind: 'checkout_completed',
            providerCheckoutRef: String(o.id),
            reference: str(o.client_reference_id) ?? str(obj(o.metadata).af_reference),
            providerChargeRef: null,
            providerSubscriptionRef: idOf(o.subscription),
            providerCustomerRef: idOf(o.customer),
          },
        ];
      }
      const status: ChargeStatus =
        type === 'checkout.session.expired'
          ? 'expired'
          : type === 'checkout.session.async_payment_failed'
            ? 'failed'
            : o.payment_status === 'paid' || o.payment_status === 'no_payment_required'
              ? 'paid'
              : 'processing';
      const pi = idOf(o.payment_intent);
      return [
        {
          kind: 'charge',
          providerChargeRef: pi ?? String(o.id),
          providerCheckoutRef: String(o.id),
          reference: str(o.client_reference_id) ?? str(obj(o.metadata).af_reference),
          snapshot: { providerChargeRef: pi ?? String(o.id), status, amountCents: num(o.amount_total) ?? 0, refundedCents: 0, currency: text(o.currency).toUpperCase(), paidAt: status === 'paid' ? fromUnix(obj(event.payload).created) : null },
        },
      ];
    }
    if (type.startsWith('payment_intent.')) {
      const snap = snapshotFromPaymentIntent(o);
      return [{ kind: 'charge', providerChargeRef: snap.providerChargeRef, reference: snap.reference ?? null, snapshot: snap }];
    }
    if (type === 'charge.refunded' || type === 'charge.refund.updated' || type === 'refund.updated' || type === 'refund.created') {
      const isRefund = o.object === 'refund';
      const pi = idOf(o.payment_intent);
      if (!pi) return [{ kind: 'ignored', reason: 'refund without payment intent' }];
      const out: NormalizedEvent[] = [
        { kind: 'refund', providerChargeRef: pi, providerRefundRef: isRefund ? String(o.id) : null, status: isRefund ? refundStatus(o.status) : 'succeeded', amountCents: isRefund ? num(o.amount) : num(o.amount_refunded) },
      ];
      if (!isRefund) {
        out.push({
          kind: 'charge',
          providerChargeRef: pi,
          reference: str(obj(o.metadata).af_reference),
          snapshot: {
            providerChargeRef: pi,
            status: o.refunded === true ? 'refunded' : 'partially_refunded',
            amountCents: num(o.amount) ?? 0,
            refundedCents: num(o.amount_refunded) ?? 0,
            currency: text(o.currency).toUpperCase(),
          },
        });
      }
      return out;
    }
    if (type.startsWith('charge.dispute.')) {
      const pi = idOf(o.payment_intent);
      if (!pi) return [{ kind: 'ignored', reason: 'dispute without payment intent' }];
      return [
        {
          kind: 'dispute',
          providerChargeRef: pi,
          providerDisputeRef: String(o.id),
          status: disputeStatus(o.status),
          amountCents: num(o.amount),
          currency: str(o.currency)?.toUpperCase() ?? null,
          reason: str(o.reason),
          evidenceDueBy: fromUnix(obj(o.evidence_details).due_by),
        },
      ];
    }
    if (type === 'account.updated') return [{ kind: 'account', accountRef: String(o.id) }];
    if (type === 'payout.paid' || type === 'payout.failed' || type === 'payout.canceled') {
      return [
        {
          kind: 'payout',
          providerPayoutRef: String(o.id),
          status: type === 'payout.paid' ? 'paid' : type === 'payout.failed' ? 'failed' : 'canceled',
          amountCents: num(o.amount),
          currency: str(o.currency)?.toUpperCase() ?? null,
          failureReason: str(o.failure_code),
          incoming: true,
        },
      ];
    }
    if (type === 'transfer.reversed') {
      return [{ kind: 'payout', providerPayoutRef: String(o.id), status: 'failed', amountCents: num(o.amount), currency: str(o.currency)?.toUpperCase() ?? null, failureReason: 'reversed', incoming: false }];
    }
    if (type.startsWith('invoice.')) {
      const sub = idOf(o.subscription);
      if (!sub) return [{ kind: 'ignored', reason: 'invoice without subscription' }];
      const status =
        type === 'invoice.paid' || o.status === 'paid'
          ? 'paid'
          : type === 'invoice.payment_failed'
            ? 'failed'
            : o.status === 'void' || type === 'invoice.voided' || type === 'invoice.marked_uncollectible'
              ? 'void'
              : 'open';
      return [
        {
          kind: 'subscription_invoice',
          providerSubscriptionRef: sub,
          providerInvoiceRef: String(o.id),
          status,
          amountCents: num(o.amount_due) ?? 0,
          currency: text(o.currency).toUpperCase(),
          dueAt: fromUnix(o.due_date) ?? fromUnix(o.next_payment_attempt) ?? fromUnix(o.created),
          paidAt: fromUnix(obj(o.status_transitions).paid_at),
          hostedUrl: str(o.hosted_invoice_url),
          attempt: num(o.attempt_count),
          failureReason: str(obj(o.last_finalization_error).code),
        },
      ];
    }
    if (type === 'customer.subscription.updated' || type === 'customer.subscription.deleted') {
      const s = String(o.status);
      return [
        {
          kind: 'subscription',
          providerSubscriptionRef: String(o.id),
          status: type.endsWith('deleted') || s === 'canceled' || s === 'incomplete_expired' ? 'canceled' : s === 'past_due' || s === 'unpaid' ? 'past_due' : s === 'incomplete' ? 'incomplete' : 'active',
        },
      ];
    }
    return [{ kind: 'ignored', reason: type }];
  }
}

function refundStatus(v: unknown): RefundStatus {
  return v === 'succeeded' ? 'succeeded' : v === 'failed' ? 'failed' : v === 'canceled' ? 'canceled' : 'pending';
}

function disputeStatus(v: unknown): DisputeStatus {
  switch (v) {
    case 'warning_needs_response':
    case 'needs_response':
      return 'needs_response';
    case 'warning_under_review':
    case 'under_review':
      return 'under_review';
    case 'won':
      return 'won';
    case 'lost':
      return 'lost';
    default:
      return 'closed';
  }
}

function snapshotFromPaymentIntent(pi: Obj): ChargeSnapshot {
  const charge = obj(pi.latest_charge);
  const refunded = num(charge.amount_refunded) ?? 0;
  const amount = num(pi.amount) ?? 0;
  let status: ChargeStatus;
  switch (pi.status) {
    case 'succeeded':
      status = charge.disputed === true ? 'disputed' : refunded >= amount && amount > 0 ? 'refunded' : refunded > 0 ? 'partially_refunded' : 'paid';
      break;
    case 'processing':
      status = 'processing';
      break;
    case 'requires_action':
      status = 'requires_action';
      break;
    case 'canceled':
      status = 'canceled';
      break;
    default:
      status = pi.last_payment_error ? 'failed' : 'pending';
  }
  const pmd = obj(charge.payment_method_details);
  const kind = str(pmd.type);
  return {
    providerChargeRef: String(pi.id),
    status,
    amountCents: amount,
    refundedCents: refunded,
    currency: text(pi.currency).toUpperCase(),
    paidAt: status === 'paid' || status === 'partially_refunded' || status === 'refunded' ? fromUnix(charge.created) : null,
    method: kind === 'card' || kind === 'pix' || kind === 'boleto' ? kind : null,
    installments: num(obj(obj(pmd.card).installments).plan ? obj(obj(obj(pmd.card).installments).plan).count : null),
    feeCents: num(pi.application_fee_amount),
    reference: str(obj(pi.metadata).af_reference),
  };
}

function accountSnapshot(a: Obj): AccountSnapshot {
  const req = obj(a.requirements);
  const due = [...((req.currently_due as string[] | undefined) ?? []), ...((req.past_due as string[] | undefined) ?? [])];
  const disabled = str(req.disabled_reason);
  const charges = a.charges_enabled === true;
  const payouts = a.payouts_enabled === true;
  const status = disabled?.startsWith('rejected')
    ? 'rejected'
    : charges && a.details_submitted === true
      ? due.length
        ? 'restricted'
        : 'active'
      : a.details_submitted === true
        ? 'restricted'
        : 'onboarding';
  return { status, chargesEnabled: charges, payoutsEnabled: payouts, requirements: [...new Set(due)].slice(0, 50) };
}
