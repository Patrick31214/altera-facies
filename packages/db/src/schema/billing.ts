import { bigint, boolean, char, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type PlanVisibility = 'public' | 'hidden' | 'promotional';
export type PlanStatus = 'draft' | 'active' | 'archived';

export const plans = pgTable('plans', {
  ...standardColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  priceMonthlyCents: bigint('price_monthly_cents', { mode: 'number' }).notNull(),
  priceAnnualCents: bigint('price_annual_cents', { mode: 'number' }).notNull(),
  trialDays: integer('trial_days').notNull().default(0),
  visibility: text('visibility').$type<PlanVisibility>().notNull().default('public'),
  status: text('status').$type<PlanStatus>().notNull().default('draft'),
  availableFrom: tstz('available_from'),
  availableUntil: tstz('available_until'),
  displayOrder: integer('display_order').notNull().default(0),
  promoLabel: text('promo_label'),
  basePlanId: uuid('base_plan_id'),
  archivedAt: tstz('archived_at'),
  archivedBy: uuid('archived_by'),
});

export const planEntitlements = pgTable('plan_entitlements', {
  ...standardColumns(),
  planId: uuid('plan_id').notNull(),
  entitlementKey: text('entitlement_key').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  limitValue: bigint('limit_value', { mode: 'number' }),
});

export type DiscountKind = 'percent' | 'fixed';

export const promoCodes = pgTable('promo_codes', {
  ...standardColumns(),
  code: text('code').notNull(),
  description: text('description'),
  discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
  percentBp: integer('percent_bp'),
  amountOffCents: bigint('amount_off_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  durationCycles: integer('duration_cycles'),
  maxRedemptions: integer('max_redemptions'),
  perCustomerLimit: integer('per_customer_limit').notNull().default(1),
  validFrom: tstz('valid_from'),
  validUntil: tstz('valid_until'),
  firstPurchaseOnly: boolean('first_purchase_only').notNull().default(false),
  allPlans: boolean('all_plans').notNull().default(true),
  status: text('status').$type<'active' | 'paused' | 'archived'>().notNull().default('active'),
  redemptionsCount: integer('redemptions_count').notNull().default(0),
});

export const promoCodePlans = pgTable('promo_code_plans', {
  ...standardColumns(),
  promoCodeId: uuid('promo_code_id').notNull(),
  planId: uuid('plan_id').notNull(),
});

export const promoLinks = pgTable('promo_links', {
  ...standardColumns(),
  promoCodeId: uuid('promo_code_id').notNull(),
  slug: text('slug').notNull(),
  planId: uuid('plan_id'),
  utmSource: text('utm_source'),
  utmMedium: text('utm_medium'),
  utmCampaign: text('utm_campaign'),
  utmContent: text('utm_content'),
  ref: text('ref'),
  status: text('status').$type<'active' | 'paused'>().notNull().default('active'),
  clicksCount: bigint('clicks_count', { mode: 'number' }).notNull().default(0),
  conversionsCount: bigint('conversions_count', { mode: 'number' }).notNull().default(0),
});

export const promoLinkClicks = pgTable('promo_link_clicks', {
  id: uuid('id').primaryKey(),
  promoLinkId: uuid('promo_link_id').notNull(),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  ipHash: bytea('ip_hash'),
  userAgent: text('user_agent'),
  referrer: text('referrer'),
});

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'paused' | 'canceled' | /* Build 4 */ 'incomplete' | 'suspended';
export type BillingCycle = 'monthly' | 'annual';

export const subscriptions = pgTable('subscriptions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  planId: uuid('plan_id').notNull(),
  status: text('status').$type<SubscriptionStatus>().notNull(),
  billingCycle: text('billing_cycle').$type<BillingCycle>().notNull(),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  unitPriceCents: bigint('unit_price_cents', { mode: 'number' }).notNull(),
  promoCodeId: uuid('promo_code_id'),
  discountKind: text('discount_kind').$type<DiscountKind>(),
  discountPercentBp: integer('discount_percent_bp'),
  discountAmountCents: bigint('discount_amount_cents', { mode: 'number' }),
  discountCyclesRemaining: integer('discount_cycles_remaining'),
  trialEndsAt: tstz('trial_ends_at'),
  startedAt: tstz('started_at').notNull().defaultNow(),
  currentPeriodStart: tstz('current_period_start').notNull(),
  currentPeriodEnd: tstz('current_period_end').notNull(),
  canceledAt: tstz('canceled_at'),
  cancelReason: text('cancel_reason'),
  endedAt: tstz('ended_at'),
  provider: text('provider'),
  providerRef: text('provider_ref'),
  // Build 4 (migration 0120): subscription charging.
  countryCode: char('country_code', { length: 2 }),
  providerCustomerRef: text('provider_customer_ref'),
  providerCheckoutRef: text('provider_checkout_ref'),
  checkoutUrl: text('checkout_url'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  graceUntil: tstz('grace_until'),
  suspendedAt: tstz('suspended_at'),
  pastDueSince: tstz('past_due_since'),
  referralCode: text('referral_code'),
  paidInvoices: integer('paid_invoices').notNull().default(0),
});

export const subscriptionEntitlementOverrides = pgTable('subscription_entitlement_overrides', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  entitlementKey: text('entitlement_key').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  limitValue: bigint('limit_value', { mode: 'number' }),
  reason: text('reason'),
  expiresAt: tstz('expires_at'),
});

export const redemptions = pgTable('redemptions', {
  ...standardColumns(),
  promoCodeId: uuid('promo_code_id').notNull(),
  promoLinkId: uuid('promo_link_id'),
  organizationId: uuid('organization_id').notNull(),
  subscriptionId: uuid('subscription_id'),
  planId: uuid('plan_id').notNull(),
  redeemedBy: uuid('redeemed_by'),
  redeemedAt: tstz('redeemed_at').notNull().defaultNow(),
  discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
  percentBp: integer('percent_bp'),
  amountOffCents: bigint('amount_off_cents', { mode: 'number' }),
  durationCycles: integer('duration_cycles'),
  status: text('status').$type<'active' | 'completed' | 'voided'>().notNull().default('active'),
});
