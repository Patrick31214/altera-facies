import type { Address } from '../countries/address';
import type { MethodKind, ProviderId } from './catalog';

/**
 * The provider-agnostic payments layer (contracts.md §8, hand-off "payments").
 *
 * One `PaymentGateway` per provider (Stripe, Asaas, Pagar.me, Mercado Pago). Card data never
 * touches our servers: card payments always go through the provider's hosted checkout or hosted
 * fields; we only keep provider references. Amounts are integer minor units (contracts.md §2).
 */
export type ChargeStatus =
  | 'pending'
  | 'processing'
  | 'requires_action'
  | 'paid'
  | 'failed'
  | 'canceled'
  | 'expired'
  | 'refunded'
  | 'partially_refunded'
  | 'disputed';

export type AccountStatus = 'pending' | 'onboarding' | 'active' | 'restricted' | 'rejected' | 'disconnected';
export type PayoutStatus = 'processing' | 'paid' | 'failed' | 'canceled';
export type RefundStatus = 'pending' | 'succeeded' | 'failed' | 'canceled';
export type DisputeStatus = 'needs_response' | 'under_review' | 'won' | 'lost' | 'closed';

/** Whose provider account an operation runs on. */
export interface AccountContext {
  /** 'platform': the platform's own account (credentials from the environment). 'connected': a clinic's or partner's. */
  readonly kind: 'platform' | 'connected';
  /** Stripe acct_…, Asaas account id, Pagar.me recipient id, Mercado Pago user id. */
  readonly accountRef?: string | null;
  /** Asaas wallet id (splits and transfers). */
  readonly walletRef?: string | null;
  /** Decrypted per-account credentials (Asaas sub-account API key, Mercado Pago OAuth tokens). Never logged. */
  readonly credentials?: Readonly<Record<string, string>> | null;
}

export const PLATFORM_ACCOUNT: AccountContext = { kind: 'platform' };

export interface PartyInfo {
  readonly name: string;
  readonly email?: string | null;
  /** Normalized tax ID (CPF/CNPJ digits, NIF…). */
  readonly taxId?: string | null;
  readonly taxIdType?: string | null;
  /** E.164. */
  readonly phone?: string | null;
  readonly countryCode: string;
  readonly address?: Address | null;
  /** The provider's customer id when already known. */
  readonly customerRef?: string | null;
}

export interface CheckoutUrls {
  readonly successUrl: string;
  readonly cancelUrl: string;
  /** Where the provider posts notifications (Mercado Pago and Pagar.me take it per request). */
  readonly notificationUrl: string;
}

export interface CreateChargeInput {
  readonly account: AccountContext;
  readonly countryCode: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly description: string;
  /** Allowed methods (the hosted page offers these). */
  readonly methods: readonly MethodKind[];
  readonly maxInstallments: number;
  readonly payer: PartyInfo | null;
  /** Our charge id, sent as the provider's external reference. */
  readonly reference: string;
  readonly idempotencyKey: string;
  /** Due date (boleto) and expiry (Pix, hosted page). */
  readonly expiresAt: Date;
  readonly urls: CheckoutUrls;
  /** The platform's fee on a connected account's charge (Stripe application fee, Mercado Pago marketplace fee). */
  readonly applicationFeeCents?: number;
}

export interface ChargeResult {
  readonly providerChargeRef: string;
  readonly providerCheckoutRef?: string | null;
  readonly status: ChargeStatus;
  readonly checkoutUrl?: string | null;
  readonly pix?: { readonly copyPaste: string; readonly qrImageUrl?: string | null; readonly expiresAt?: Date | null } | null;
  readonly boleto?: { readonly url: string; readonly barcode?: string | null } | null;
}

/** The provider's truth about a charge (reconciliation, webhook confirmation). */
export interface ChargeSnapshot {
  readonly providerChargeRef: string;
  readonly status: ChargeStatus;
  readonly amountCents: number;
  readonly refundedCents: number;
  readonly currency: string;
  readonly paidAt?: Date | null;
  readonly method?: MethodKind | null;
  readonly installments?: number | null;
  readonly feeCents?: number | null;
  /** Our reference, when the provider echoes it. */
  readonly reference?: string | null;
}

export interface RefundInput {
  readonly account: AccountContext;
  readonly providerChargeRef: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly reason: string;
  readonly idempotencyKey: string;
}

export interface CreateSubscriptionInput {
  readonly account: AccountContext;
  readonly countryCode: string;
  readonly customer: PartyInfo;
  readonly amountCents: number;
  readonly currency: string;
  readonly interval: 'month' | 'year';
  readonly description: string;
  /** Our subscription id. */
  readonly reference: string;
  readonly idempotencyKey: string;
  readonly methods: readonly MethodKind[];
  /** First charge date (after a trial). */
  readonly firstChargeAt: Date;
  readonly urls: CheckoutUrls;
}

export interface SubscriptionResult {
  readonly providerSubscriptionRef: string | null;
  readonly providerCustomerRef: string | null;
  /** Hosted page to enter the card (Stripe Checkout) or pay the first charge. */
  readonly checkoutUrl: string | null;
  readonly providerCheckoutRef?: string | null;
}

export interface CreateAccountInput {
  readonly countryCode: string;
  readonly business: PartyInfo & { readonly legalName?: string | null };
  readonly urls: { readonly returnUrl: string; readonly refreshUrl: string };
  readonly idempotencyKey: string;
  /** Our payment account id. */
  readonly reference: string;
}

export interface AccountResult {
  readonly accountRef: string;
  readonly walletRef?: string | null;
  readonly credentials?: Record<string, string> | null;
  readonly credentialsExpiresAt?: Date | null;
  readonly status: AccountStatus;
  readonly onboardingUrl?: string | null;
}

export interface AccountSnapshot {
  readonly status: AccountStatus;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  /** What the provider still needs (codes, not personal data). */
  readonly requirements: readonly string[];
}

export type PayoutDestination =
  | { readonly kind: 'pix'; readonly key: string; readonly keyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random' }
  | { readonly kind: 'connected_account'; readonly accountRef: string };

export interface PayoutInput {
  readonly account: AccountContext;
  readonly destination: PayoutDestination;
  readonly amountCents: number;
  readonly currency: string;
  readonly description: string;
  readonly reference: string;
  readonly idempotencyKey: string;
}

export interface PayoutResult {
  readonly providerPayoutRef: string;
  readonly status: PayoutStatus;
  readonly failureReason?: string | null;
}

/** A verified webhook delivery. */
export interface VerifiedEvent {
  readonly provider: ProviderId;
  /** Provider event id (or a hash of the delivery when the provider has none). */
  readonly eventRef: string;
  readonly type: string;
  /** Connected account the event belongs to (Stripe Connect account, Mercado Pago seller). */
  readonly accountRef: string | null;
  readonly payload: unknown;
}

/** What an event means for our records, independent of the provider. */
export type NormalizedEvent =
  | { readonly kind: 'charge'; readonly providerChargeRef: string; readonly reference: string | null; readonly snapshot: ChargeSnapshot | null; readonly providerCheckoutRef?: string | null }
  | { readonly kind: 'checkout_completed'; readonly providerCheckoutRef: string; readonly reference: string | null; readonly providerChargeRef: string | null; readonly providerSubscriptionRef: string | null; readonly providerCustomerRef: string | null }
  | { readonly kind: 'refund'; readonly providerChargeRef: string; readonly providerRefundRef: string | null; readonly status: RefundStatus; readonly amountCents: number | null }
  | {
      readonly kind: 'dispute';
      readonly providerChargeRef: string;
      readonly providerDisputeRef: string;
      readonly status: DisputeStatus;
      readonly amountCents: number | null;
      readonly currency: string | null;
      readonly reason: string | null;
      readonly evidenceDueBy: Date | null;
    }
  | { readonly kind: 'account'; readonly accountRef: string }
  | { readonly kind: 'payout'; readonly providerPayoutRef: string; readonly status: PayoutStatus; readonly amountCents: number | null; readonly currency: string | null; readonly failureReason: string | null; readonly incoming: boolean }
  | {
      readonly kind: 'subscription_invoice';
      readonly providerSubscriptionRef: string;
      readonly providerInvoiceRef: string;
      readonly status: 'open' | 'paid' | 'failed' | 'void' | 'refunded';
      readonly amountCents: number;
      readonly currency: string;
      readonly dueAt: Date | null;
      readonly paidAt: Date | null;
      readonly hostedUrl: string | null;
      readonly attempt: number | null;
      readonly failureReason: string | null;
    }
  | { readonly kind: 'subscription'; readonly providerSubscriptionRef: string; readonly status: 'active' | 'past_due' | 'canceled' | 'incomplete' }
  | { readonly kind: 'ignored'; readonly reason: string };

/** One provider's adapter. Every method is idempotent on `idempotencyKey` where the provider supports it. */
export interface PaymentGateway {
  readonly id: ProviderId;
  /** Whether the platform's credentials for this provider are configured. */
  configured(): boolean;
  createCharge(input: CreateChargeInput): Promise<ChargeResult>;
  getCharge(account: AccountContext, providerChargeRef: string): Promise<ChargeSnapshot>;
  cancelCharge(account: AccountContext, providerChargeRef: string): Promise<void>;
  refund(input: RefundInput): Promise<{ providerRefundRef: string; status: RefundStatus }>;
  createSubscription?(input: CreateSubscriptionInput): Promise<SubscriptionResult>;
  updateSubscriptionAmount?(account: AccountContext, providerSubscriptionRef: string, amountCents: number, currency: string, interval: 'month' | 'year'): Promise<void>;
  cancelSubscription?(account: AccountContext, providerSubscriptionRef: string): Promise<void>;
  /** Stops (or resumes) renewal at the end of the current period, where the provider supports it. */
  setCancelAtPeriodEnd?(account: AccountContext, providerSubscriptionRef: string, value: boolean): Promise<void>;
  /** A provider-hosted page where the customer manages the payment method (Stripe customer portal). */
  billingPortal?(providerCustomerRef: string, returnUrl: string): Promise<{ url: string }>;
  /** Retries the payment of an open subscription invoice (dunning). */
  retryInvoice?(account: AccountContext, providerInvoiceRef: string): Promise<{ status: 'paid' | 'open' | 'failed' }>;
  createConnectedAccount?(input: CreateAccountInput): Promise<AccountResult>;
  onboardingLink?(account: AccountContext, urls: { returnUrl: string; refreshUrl: string }): Promise<{ url: string }>;
  getConnectedAccount?(account: AccountContext): Promise<AccountSnapshot>;
  /** OAuth providers (Mercado Pago): the authorization URL a clinic follows to connect its account. */
  authorizeUrl?(input: { countryCode: string; state: string; redirectUri: string }): string;
  exchangeAuthorizationCode?(input: { code: string; redirectUri: string }): Promise<AccountResult>;
  refreshCredentials?(account: AccountContext): Promise<AccountResult>;
  createPayout?(input: PayoutInput): Promise<PayoutResult>;
  /** Sends the clinic's written evidence for a dispute (where the provider accepts it by API). */
  submitDisputeEvidence?(account: AccountContext, providerDisputeRef: string, text: string): Promise<void>;
  verifyWebhook(rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>, now: Date): VerifiedEvent;
  normalizeEvent(event: VerifiedEvent): NormalizedEvent[];
}
