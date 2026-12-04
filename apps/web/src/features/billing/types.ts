import type { paths } from '@af/sdk';

/** Response bodies of the billing and payments endpoints (generated from the OpenAPI document). */
type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;

export type BillingStatus = Get<'/org/billing/subscription'>;
export type BillingSubscription = NonNullable<BillingStatus['subscription']>;
export type Offers = Get<'/org/billing/plans'>;
export type Offer = Offers['items'][number];
export type InvoicePage = Get<'/org/billing/invoices'>;
export type Invoice = InvoicePage['items'][number];
export type InvoiceDetail = Get<'/org/billing/invoices/{invoiceId}'>;
export type FounderInvoicePage = Get<'/founder/invoices'>;
export type FounderInvoice = FounderInvoicePage['items'][number];
export type DunningRules = Get<'/founder/billing/dunning'>;
export type DunningRule = DunningRules['default'];
export type PaymentsOverview = Get<'/founder/payments'>;
export type PaymentEventPage = Get<'/founder/payments/events'>;
export type PaymentEvent = PaymentEventPage['items'][number];
export type ReceivingAccounts = Get<'/org/payments/accounts'>;
export type ReceivingAccount = ReceivingAccounts['accounts'][number];
export type ChargePage = Get<'/org/payments/charges'>;
export type Charge = ChargePage['items'][number];
export type PublicCharge = Get<'/public/pay/{token}'>;
export type DisputeList = Get<'/org/payments/disputes'>;
export type Dispute = DisputeList['items'][number];
export type DisputeDetail = Get<'/org/payments/disputes/{disputeId}'>;
export type OrgPayoutPage = Get<'/org/payments/payouts'>;
export type OrgPayout = Get<'/org/payments/payouts/{payoutId}'>;
