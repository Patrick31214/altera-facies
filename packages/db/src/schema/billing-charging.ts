import { bigint, boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

/** Build 4 — subscription charging (migration 0120). */
export type InvoiceStatus = 'open' | 'paid' | 'void' | 'uncollectible' | 'refunded' | 'partially_refunded';

export interface InvoiceLine {
  description: string;
  quantity: number;
  unitAmountCents: number;
  amountCents: number;
}

export const invoiceNumberSequences = pgTable('invoice_number_sequences', {
  year: integer('year').primaryKey(),
  lastNumber: integer('last_number').notNull().default(0),
});

export const invoices = pgTable('invoices', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  planId: uuid('plan_id').notNull(),
  number: text('number').notNull(),
  status: text('status').$type<InvoiceStatus>().notNull().default('open'),
  currency: char('currency', { length: 3 }).notNull(),
  subtotalCents: bigint('subtotal_cents', { mode: 'number' }).notNull(),
  discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
  totalCents: bigint('total_cents', { mode: 'number' }).notNull(),
  amountPaidCents: bigint('amount_paid_cents', { mode: 'number' }).notNull().default(0),
  amountRefundedCents: bigint('amount_refunded_cents', { mode: 'number' }).notNull().default(0),
  lines: jsonb('lines').$type<InvoiceLine[]>().notNull().default([]),
  periodStart: tstz('period_start').notNull(),
  periodEnd: tstz('period_end').notNull(),
  dueAt: tstz('due_at').notNull(),
  paidAt: tstz('paid_at'),
  voidedAt: tstz('voided_at'),
  voidReason: text('void_reason'),
  provider: text('provider').$type<'stripe' | 'asaas' | 'pagarme' | 'mercadopago' | 'manual'>().notNull(),
  providerInvoiceRef: text('provider_invoice_ref'),
  hostedUrl: text('hosted_url'),
  attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: tstz('next_attempt_at'),
  lastFailureReason: text('last_failure_reason'),
  customerName: text('customer_name').notNull(),
  customerTaxIdType: text('customer_tax_id_type'),
  customerTaxIdCiphertext: text('customer_tax_id_ciphertext'),
  customerAddressLines: text('customer_address_lines').array().notNull().default([]),
  customerCountry: char('customer_country', { length: 2 }).notNull(),
  receiptNumber: text('receipt_number'),
  sequence: integer('sequence').notNull().default(1),
});

export const dunningPolicies = pgTable('dunning_policies', {
  ...standardColumns(),
  countryCode: char('country_code', { length: 2 }),
  retryDays: integer('retry_days').array().notNull().default([1, 3, 5, 7]),
  reminderDaysBefore: integer('reminder_days_before').array().notNull().default([3, 0]),
  graceDays: integer('grace_days').notNull().default(7),
  cancelAfterDays: integer('cancel_after_days').notNull().default(45),
  reactivateOnPayment: boolean('reactivate_on_payment').notNull().default(true),
  incompleteExpiryHours: integer('incomplete_expiry_hours').notNull().default(24),
});

export type DunningKind = 'reminder' | 'retry' | 'suspend' | 'reactivate' | 'cancel' | 'trial_ending' | 'checkout_expired';

export const dunningActions = pgTable('dunning_actions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  invoiceId: uuid('invoice_id'),
  kind: text('kind').$type<DunningKind>().notNull(),
  result: text('result').$type<'done' | 'paid' | 'failed' | 'skipped'>().notNull(),
  note: text('note'),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
});
