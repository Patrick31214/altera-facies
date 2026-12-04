// Build 2 · Finance AI and Smart Pricing: Drizzle tables (mirror of this module's migrations).
import { bigint, char, date, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

/** Migration 0285. */
export type CardSettlement = 'upfront' | 'per_installment';
export type CostRateKind = 'professional' | 'room';
export type ExpenseCategory =
  | 'rent'
  | 'payroll'
  | 'professional_fees'
  | 'supplies'
  | 'equipment'
  | 'marketing'
  | 'software'
  | 'utilities'
  | 'taxes'
  | 'financial'
  | 'maintenance'
  | 'other';
export type PriceSuggestionStatus = 'open' | 'confirmed' | 'dismissed' | 'superseded';

/** What the pricing engine read when it suggested a price (kept as it was). */
export interface PriceSuggestionInputs {
  sessions: number;
  productCents: number;
  timeCents: number;
  feeCents: number;
  /** True when no completed session fed the cost (estimated from the procedure's duration and rates). */
  estimated: boolean;
  costPlusCents: number;
  demand: { recent: number; previous: number; adjustBp: number };
  band: { minCents: number; maxCents: number } | null;
  roundingMinor: number;
  lookbackDays: number;
}

export const financeSettings = pgTable('finance_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  targetMarginBp: integer('target_margin_bp').notNull().default(4000),
  pricingLookbackDays: integer('pricing_lookback_days').notNull().default(90),
  priceRoundingMinor: bigint('price_rounding_minor', { mode: 'number' }),
  cardSettlement: text('card_settlement').$type<CardSettlement>().notNull().default('upfront'),
  marginDropAlertBp: integer('margin_drop_alert_bp').notNull().default(1000),
  overdueAlertDays: integer('overdue_alert_days').notNull().default(7),
});

export const financeCostRates = pgTable('finance_cost_rates', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  kind: text('kind').$type<CostRateKind>().notNull(),
  subjectId: uuid('subject_id'),
  hourlyCostCents: bigint('hourly_cost_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
  notes: text('notes'),
});

export const financeProcedurePricing = pgTable('finance_procedure_pricing', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  procedureId: uuid('procedure_id').notNull(),
  targetMarginBp: integer('target_margin_bp'),
  marketMinCents: bigint('market_min_cents', { mode: 'number' }),
  marketMaxCents: bigint('market_max_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  notes: text('notes'),
});

export const financeExpenses = pgTable('finance_expenses', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  category: text('category').$type<ExpenseCategory>().notNull(),
  description: text('description').notNull(),
  supplier: text('supplier'),
  documentRef: text('document_ref'),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  dueOn: date('due_on', { mode: 'string' }).notNull(),
  paidOn: date('paid_on', { mode: 'string' }),
  notes: text('notes'),
});

export type ResolutionKind = 'paid_outside' | 'uncollectible' | 'not_owed';
export type OutsideMethod = 'cash' | 'pix' | 'bank_transfer' | 'card_machine' | 'other';

export const financeReceivableResolutions = pgTable('finance_receivable_resolutions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  kind: text('kind').$type<ResolutionKind>().notNull(),
  method: text('method').$type<OutsideMethod>(),
  settledOn: date('settled_on', { mode: 'string' }).notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  reason: text('reason').notNull(),
});

export const financePriceSuggestions = pgTable('finance_price_suggestions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  procedureId: uuid('procedure_id').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  currentPriceCents: bigint('current_price_cents', { mode: 'number' }),
  suggestedPriceCents: bigint('suggested_price_cents', { mode: 'number' }).notNull(),
  costPerSessionCents: bigint('cost_per_session_cents', { mode: 'number' }).notNull(),
  targetMarginBp: integer('target_margin_bp').notNull(),
  inputs: jsonb('inputs').$type<PriceSuggestionInputs>().notNull(),
  reasons: text('reasons').array().notNull().default([]),
  status: text('status').$type<PriceSuggestionStatus>().notNull().default('open'),
  aiExplanation: text('ai_explanation'),
  aiRefinedPriceCents: bigint('ai_refined_price_cents', { mode: 'number' }),
  aiModel: text('ai_model'),
  aiCostCents: bigint('ai_cost_cents', { mode: 'number' }),
  aiCostCurrency: char('ai_cost_currency', { length: 3 }),
  aiExplainedAt: tstz('ai_explained_at'),
  aiExplainedBy: uuid('ai_explained_by'),
  confirmedPriceCents: bigint('confirmed_price_cents', { mode: 'number' }),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  decisionNote: text('decision_note'),
});
