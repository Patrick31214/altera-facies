import { bigint, boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

/** Build 4 — the payments layer (migration 0110). */
export type PaymentProviderId = 'stripe' | 'asaas' | 'pagarme' | 'mercadopago';
export type PaymentAccountStatus = 'pending' | 'onboarding' | 'active' | 'restricted' | 'rejected' | 'disconnected';
export type PaymentChargeStatus = 'pending' | 'processing' | 'requires_action' | 'paid' | 'failed' | 'canceled' | 'expired' | 'refunded' | 'partially_refunded' | 'disputed';
export type PaymentMethod = 'card' | 'pix' | 'boleto' | 'debit' | 'bank_transfer';

export const paymentAccounts = pgTable('payment_accounts', {
  ...standardColumns(),
  ownerType: text('owner_type').$type<'organization' | 'partner' | 'sales_agent'>().notNull(),
  organizationId: uuid('organization_id'),
  ownerUserId: uuid('owner_user_id'),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  providerAccountRef: text('provider_account_ref'),
  walletRef: text('wallet_ref'),
  credentialsCiphertext: text('credentials_ciphertext'),
  credentialsExpiresAt: tstz('credentials_expires_at'),
  status: text('status').$type<PaymentAccountStatus>().notNull().default('pending'),
  chargesEnabled: boolean('charges_enabled').notNull().default(false),
  payoutsEnabled: boolean('payouts_enabled').notNull().default(false),
  requirements: text('requirements').array().notNull().default([]),
  isDefault: boolean('is_default').notNull().default(false),
  lastSyncedAt: tstz('last_synced_at'),
  disconnectedAt: tstz('disconnected_at'),
});

export const paymentCustomers = pgTable('payment_customers', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  accountId: uuid('account_id'),
  partyType: text('party_type').$type<'organization' | 'patient' | 'partner' | 'payer'>().notNull(),
  partyId: uuid('party_id').notNull(),
  providerCustomerRef: text('provider_customer_ref').notNull(),
});

export const paymentCharges = pgTable('payment_charges', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  purpose: text('purpose').$type<'patient' | 'subscription'>().notNull(),
  accountId: uuid('account_id'),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  providerChargeRef: text('provider_charge_ref'),
  providerCheckoutRef: text('provider_checkout_ref'),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  refundedCents: bigint('refunded_cents', { mode: 'number' }).notNull().default(0),
  applicationFeeCents: bigint('application_fee_cents', { mode: 'number' }).notNull().default(0),
  providerFeeCents: bigint('provider_fee_cents', { mode: 'number' }),
  methods: text('methods').array().$type<PaymentMethod[]>().notNull(),
  method: text('method').$type<PaymentMethod>(),
  maxInstallments: integer('max_installments').notNull().default(1),
  installments: integer('installments'),
  status: text('status').$type<PaymentChargeStatus>().notNull().default('pending'),
  description: text('description').notNull(),
  payerName: text('payer_name'),
  payerEmailCiphertext: text('payer_email_ciphertext'),
  payerTaxIdCiphertext: text('payer_tax_id_ciphertext'),
  payerPartyType: text('payer_party_type').$type<'organization' | 'patient' | 'partner' | 'payer'>(),
  payerPartyId: uuid('payer_party_id'),
  sourceType: text('source_type'),
  sourceId: uuid('source_id'),
  checkoutUrl: text('checkout_url'),
  pixCopyPaste: text('pix_copy_paste'),
  pixExpiresAt: tstz('pix_expires_at'),
  boletoUrl: text('boleto_url'),
  boletoBarcode: text('boleto_barcode'),
  linkToken: text('link_token').notNull(),
  expiresAt: tstz('expires_at').notNull(),
  paidAt: tstz('paid_at'),
  canceledAt: tstz('canceled_at'),
  failureCode: text('failure_code'),
  lastSyncedAt: tstz('last_synced_at'),
  idempotencyKey: text('idempotency_key').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
});

export const paymentRefunds = pgTable('payment_refunds', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  reason: text('reason').notNull(),
  status: text('status').$type<'pending' | 'succeeded' | 'failed' | 'canceled'>().notNull().default('pending'),
  providerRefundRef: text('provider_refund_ref'),
  requestedBy: uuid('requested_by'),
  idempotencyKey: text('idempotency_key').notNull(),
});

export const paymentDisputes = pgTable('payment_disputes', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  providerDisputeRef: text('provider_dispute_ref').notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  reason: text('reason'),
  status: text('status').$type<'needs_response' | 'under_review' | 'won' | 'lost' | 'closed'>().notNull(),
  evidenceDueBy: tstz('evidence_due_by'),
  evidenceNote: text('evidence_note'),
  respondedBy: uuid('responded_by'),
  respondedAt: tstz('responded_at'),
  openedAt: tstz('opened_at').notNull().defaultNow(),
  closedAt: tstz('closed_at'),
});

export const paymentEvents = pgTable('payment_events', {
  ...standardColumns(),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  eventRef: text('event_ref').notNull(),
  eventType: text('event_type').notNull(),
  accountRef: text('account_ref'),
  payloadCiphertext: text('payload_ciphertext').notNull(),
  status: text('status').$type<'received' | 'processed' | 'ignored' | 'failed'>().notNull().default('received'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  receivedAt: tstz('received_at').notNull().defaultNow(),
  processedAt: tstz('processed_at'),
});

export const paymentPayouts = pgTable('payment_payouts', {
  ...standardColumns(),
  direction: text('direction').$type<'outgoing' | 'incoming'>().notNull(),
  beneficiaryType: text('beneficiary_type').$type<'partner' | 'sales_agent' | 'organization'>().notNull(),
  beneficiaryUserId: uuid('beneficiary_user_id'),
  organizationId: uuid('organization_id'),
  accountId: uuid('account_id'),
  provider: text('provider').$type<PaymentProviderId>().notNull(),
  providerPayoutRef: text('provider_payout_ref'),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  method: text('method').$type<'pix' | 'connected_account' | 'provider'>().notNull(),
  destinationCiphertext: text('destination_ciphertext'),
  destinationHint: text('destination_hint'),
  status: text('status').$type<'pending_approval' | 'approved' | 'processing' | 'paid' | 'failed' | 'canceled'>().notNull().default('pending_approval'),
  description: text('description').notNull(),
  requestedBy: uuid('requested_by'),
  approvedBy: uuid('approved_by'),
  approvedAt: tstz('approved_at'),
  paidAt: tstz('paid_at'),
  failureReason: text('failure_reason'),
  idempotencyKey: text('idempotency_key').notNull(),
});

export const paymentReconciliationRuns = pgTable('payment_reconciliation_runs', {
  ...standardColumns(),
  provider: text('provider'),
  startedAt: tstz('started_at').notNull().defaultNow(),
  finishedAt: tstz('finished_at'),
  checked: integer('checked').notNull().default(0),
  corrected: integer('corrected').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  corrections: jsonb('corrections').$type<unknown[]>().notNull().default([]),
  status: text('status').$type<'running' | 'completed' | 'failed'>().notNull().default('running'),
});
