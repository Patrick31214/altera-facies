import { bigint, boolean, char, date, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, inet, standardColumns, tstz } from './_common';

export const usagePrices = pgTable('usage_prices', {
  ...standardColumns(),
  meterKey: text('meter_key').notNull(),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  unitPriceCents: bigint('unit_price_cents', { mode: 'number' }).notNull(),
  unitCostCents: bigint('unit_cost_cents', { mode: 'number' }).notNull().default(0),
  perQuantity: integer('per_quantity').notNull().default(1),
  effectiveFrom: tstz('effective_from').notNull().defaultNow(),
  effectiveUntil: tstz('effective_until'),
  note: text('note'),
  /** Build 4: the country this price applies to; null = the default price (migration 0100). */
  countryCode: char('country_code', { length: 2 }),
});

export const spendLedger = pgTable(
  'spend_ledger',
  {
    id: uuid('id').notNull(),
    occurredAt: tstz('occurred_at').notNull().defaultNow(),
    organizationId: uuid('organization_id'),
    clinicId: uuid('clinic_id'),
    meterKey: text('meter_key').notNull(),
    quantity: bigint('quantity', { mode: 'number' }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
    currency: char('currency', { length: 3 }).notNull().default('BRL'),
    usagePriceId: uuid('usage_price_id'),
    sourceType: text('source_type').$type<'job' | 'action' | 'adjustment'>().notNull(),
    sourceId: text('source_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id'),
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.id, t.occurredAt] })],
);

export const spendLedgerKeys = pgTable('spend_ledger_keys', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  ledgerId: uuid('ledger_id').notNull(),
  occurredAt: tstz('occurred_at').notNull(),
});

export type SpendPeriod = 'day' | 'month';

export const spendCounters = pgTable(
  'spend_counters',
  {
    scopeKey: text('scope_key').notNull(),
    organizationId: uuid('organization_id'),
    meterKey: text('meter_key').notNull(),
    period: text('period').$type<SpendPeriod>().notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull().default(0),
    costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
    quantity: bigint('quantity', { mode: 'number' }).notNull().default(0),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scopeKey, t.meterKey, t.period, t.periodStart] })],
);

export const spendLimits = pgTable('spend_limits', {
  ...standardColumns(),
  scopeType: text('scope_type').$type<'platform' | 'organization'>().notNull(),
  organizationId: uuid('organization_id'),
  meterKey: text('meter_key').notNull().default('*'),
  period: text('period').$type<SpendPeriod>().notNull(),
  measure: text('measure').$type<'cost' | 'amount'>().notNull().default('cost'),
  limitCents: bigint('limit_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  alertAtPct: integer('alert_at_pct').notNull().default(80),
});

export const spendKillSwitches = pgTable('spend_kill_switches', {
  ...standardColumns(),
  scopeType: text('scope_type').$type<'platform' | 'organization'>().notNull(),
  organizationId: uuid('organization_id'),
  reason: text('reason').notNull(),
  activatedBy: uuid('activated_by'),
  activatedAt: tstz('activated_at').notNull().defaultNow(),
  releasedBy: uuid('released_by'),
  releasedAt: tstz('released_at'),
});

export type AiProposalStatus = 'pending' | 'rejected' | 'expired' | 'executed' | 'failed';

export const aiProposals = pgTable('ai_proposals', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  actionId: text('action_id').notNull(),
  input: jsonb('input').$type<unknown>().notNull(),
  inputHash: bytea('input_hash').notNull(),
  rationale: text('rationale').notNull(),
  requestedBy: uuid('requested_by').notNull(),
  model: text('model'),
  conversationRef: text('conversation_ref'),
  status: text('status').$type<AiProposalStatus>().notNull().default('pending'),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  decisionNote: text('decision_note'),
  executedAt: tstz('executed_at'),
  result: jsonb('result').$type<unknown>(),
  errorCode: text('error_code'),
  expiresAt: tstz('expires_at').notNull(),
});

export const settings = pgTable('settings', {
  ...standardColumns(),
  scopeType: text('scope_type').$type<'platform' | 'organization' | 'clinic' | 'user'>().notNull(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  userId: uuid('user_id'),
  key: text('key').notNull(),
  value: jsonb('value').$type<unknown>().notNull(),
});

export const featureFlags = pgTable('feature_flags', {
  ...standardColumns(),
  key: text('key').notNull(),
  description: text('description').notNull(),
  defaultEnabled: boolean('default_enabled').notNull().default(false),
});

export const featureFlagOverrides = pgTable('feature_flag_overrides', {
  ...standardColumns(),
  flagId: uuid('flag_id').notNull(),
  organizationId: uuid('organization_id'),
  userId: uuid('user_id'),
  enabled: boolean('enabled').notNull(),
});

export const encryptionKeys = pgTable('encryption_keys', {
  ...standardColumns(),
  purpose: text('purpose').$type<'field'>().notNull(),
  kekId: text('kek_id').notNull(),
  wrappedKey: bytea('wrapped_key').notNull(),
  status: text('status').$type<'active' | 'decrypt_only' | 'retired'>().notNull().default('active'),
});

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    principal: text('principal').notNull(),
    key: text('key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: bytea('request_hash').notNull(),
    state: text('state').$type<'in_progress' | 'completed'>().notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body').$type<unknown>(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.principal, t.key] })],
);

export type AuditActorType = 'user' | 'founder' | 'system' | 'ai' | /* Build 2 */ 'patient';
export type AuditOutcome = 'success' | 'denied' | 'failure';

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').notNull(),
    occurredAt: tstz('occurred_at').notNull().defaultNow(),
    organizationId: uuid('organization_id'),
    clinicId: uuid('clinic_id'),
    actorType: text('actor_type').$type<AuditActorType>().notNull(),
    actorUserId: uuid('actor_user_id'),
    aiProposalId: uuid('ai_proposal_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    outcome: text('outcome').$type<AuditOutcome>().notNull(),
    reason: text('reason'),
    before: jsonb('before').$type<unknown>(),
    after: jsonb('after').$type<unknown>(),
    metadata: jsonb('metadata').$type<unknown>(),
    ip: inet('ip'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    sessionId: uuid('session_id'),
  },
  (t) => [primaryKey({ columns: [t.id, t.occurredAt] })],
);
