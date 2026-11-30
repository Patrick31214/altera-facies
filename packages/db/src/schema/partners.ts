import { bigint, boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

/** Build 4 — partners and affiliates (migration 0130). */
export interface CommissionTier {
  readonly minSales: number;
  readonly percentBp?: number;
  readonly amountCents?: number;
}

export const commissionRules = pgTable('commission_rules', {
  ...standardColumns(),
  name: text('name').notNull(),
  kind: text('kind').$type<'percent' | 'fixed'>().notNull(),
  percentBp: integer('percent_bp'),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  duration: text('duration').$type<'one_off' | 'recurring'>().notNull(),
  recurringMonths: integer('recurring_months'),
  tiers: jsonb('tiers').$type<CommissionTier[]>().notNull().default([]),
  appliesTo: text('applies_to').$type<'affiliate' | 'partner' | 'any'>().notNull().default('any'),
  isDefault: boolean('is_default').notNull().default(false),
  status: text('status').$type<'active' | 'archived'>().notNull().default('active'),
  description: text('description'),
});

export type PartnerKind = 'affiliate' | 'partner';
export type PartnerStatus = 'pending' | 'active' | 'suspended';

export const partners = pgTable('partners', {
  ...standardColumns(),
  kind: text('kind').$type<PartnerKind>().notNull(),
  displayName: text('display_name').notNull(),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailBidx: bytea('email_bidx').notNull(),
  userId: uuid('user_id'),
  invitationId: uuid('invitation_id'),
  origin: text('origin'),
  countryCode: char('country_code', { length: 2 }).notNull().default('BR'),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  status: text('status').$type<PartnerStatus>().notNull().default('pending'),
  commissionRuleId: uuid('commission_rule_id'),
  dealLabel: text('deal_label'),
  dealTerms: text('deal_terms'),
  taxIdType: text('tax_id_type'),
  taxIdCiphertext: text('tax_id_ciphertext'),
  taxIdBidx: bytea('tax_id_bidx'),
  legalName: text('legal_name'),
  pixKeyType: text('pix_key_type').$type<'cpf' | 'cnpj' | 'email' | 'phone' | 'random'>(),
  pixKeyCiphertext: text('pix_key_ciphertext'),
  pixKeyHint: text('pix_key_hint'),
  payoutAccountId: uuid('payout_account_id'),
  suspendedReason: text('suspended_reason'),
  notes: text('notes'),
});

export const partnerLinks = pgTable('partner_links', {
  ...standardColumns(),
  partnerId: uuid('partner_id').notNull(),
  code: text('code').notNull(),
  slug: text('slug').notNull(),
  label: text('label'),
  landingPath: text('landing_path').notNull().default('/'),
  utmSource: text('utm_source'),
  utmMedium: text('utm_medium'),
  utmCampaign: text('utm_campaign'),
  status: text('status').$type<'active' | 'paused'>().notNull().default('active'),
  clicksCount: bigint('clicks_count', { mode: 'number' }).notNull().default(0),
  signupsCount: bigint('signups_count', { mode: 'number' }).notNull().default(0),
  conversionsCount: bigint('conversions_count', { mode: 'number' }).notNull().default(0),
});

export const partnerLinkClicks = pgTable('partner_link_clicks', {
  id: uuid('id').primaryKey(),
  linkId: uuid('link_id').notNull(),
  partnerId: uuid('partner_id').notNull(),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  ipHash: bytea('ip_hash'),
  visitorHash: bytea('visitor_hash'),
  referrerHost: text('referrer_host'),
  device: text('device').$type<'mobile' | 'tablet' | 'desktop' | 'bot' | 'unknown'>(),
});

export type AttributionRejection = 'self_referral' | 'same_tax_id' | 'same_email_domain' | 'same_ip' | 'partner_inactive' | 'already_attributed';

export const partnerAttributions = pgTable('partner_attributions', {
  ...standardColumns(),
  partnerId: uuid('partner_id').notNull(),
  linkId: uuid('link_id'),
  referredOrganizationId: uuid('referred_organization_id').notNull(),
  subscriptionId: uuid('subscription_id'),
  codeUsed: text('code_used').notNull(),
  status: text('status').$type<'active' | 'rejected' | 'replaced'>().notNull(),
  rejectionReason: text('rejection_reason').$type<AttributionRejection>(),
  attributedAt: tstz('attributed_at').notNull(),
  firstPaidAt: tstz('first_paid_at'),
  paidInvoices: integer('paid_invoices').notNull().default(0),
});

export type CommissionEntryKind = 'accrual' | 'reversal' | 'adjustment' | 'payout' | 'payout_return';

export const commissionEntries = pgTable('commission_entries', {
  id: uuid('id').primaryKey(),
  partnerId: uuid('partner_id').notNull(),
  attributionId: uuid('attribution_id'),
  referredOrganizationId: uuid('referred_organization_id'),
  invoiceId: uuid('invoice_id'),
  payoutId: uuid('payout_id'),
  kind: text('kind').$type<CommissionEntryKind>().notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  baseCents: bigint('base_cents', { mode: 'number' }),
  rateBp: integer('rate_bp'),
  ruleId: uuid('rule_id'),
  tierIndex: integer('tier_index'),
  invoiceSequence: integer('invoice_sequence'),
  availableAt: tstz('available_at').notNull(),
  sourceKey: text('source_key').notNull(),
  reason: text('reason'),
  actorUserId: uuid('actor_user_id'),
  createdAt: tstz('created_at').notNull().defaultNow(),
});
