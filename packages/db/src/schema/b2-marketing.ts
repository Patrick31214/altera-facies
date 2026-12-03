// Build 2 · Business AI and Marketing AI: Drizzle tables (mirror of migrations 0290 and 0291).
import { bigint, boolean, char, integer, jsonb, pgTable, smallint, text, time, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

export type MarketingChannel = 'whatsapp' | 'email';
export type MarketingPreferenceStatus = 'opted_in' | 'opted_out';
export type MarketingPreferenceSource =
  'in_person' | 'signed_form' | 'phone' | 'patient_portal' | 'whatsapp_keyword' | 'unsubscribe_link' | 'import';
export type CampaignStatus = 'draft' | 'in_review' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'stopped';
export type RecipientStatus = 'pending' | 'queued' | 'skipped' | 'failed' | 'cancelled';

/** The estimate a person saw when confirming a campaign (money in minor units). */
export interface CampaignEstimateSnapshot {
  readonly recipients: number;
  readonly excluded: Readonly<Record<string, number>>;
  readonly sender: 'platform' | 'own' | 'email' | 'none';
  readonly meter: string | null;
  readonly unitPriceCents: number;
  readonly perQuantity: number;
  readonly amountCents: number;
  readonly costCents: number;
  readonly currency: string;
  readonly priced: boolean;
}

export const marketingSettings = pgTable('marketing_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  categoryIntervals: jsonb('category_intervals').$type<Record<string, number>>().notNull().default({}),
  procedureIntervals: jsonb('procedure_intervals').$type<Record<string, number>>().notNull().default({}),
  sendDays: smallint('send_days').array().notNull().default([1, 2, 3, 4, 5, 6]),
  sendFrom: time('send_from').notNull().default('09:00'),
  sendUntil: time('send_until').notNull().default('20:00'),
  ratePerMinute: integer('rate_per_minute').notNull().default(30),
  frequencyCapDays: integer('frequency_cap_days').notNull().default(7),
  attributionDays: integer('attribution_days').notNull().default(14),
});

export const marketingPreferences = pgTable('marketing_preferences', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  channel: text('channel').$type<MarketingChannel>().notNull(),
  status: text('status').$type<MarketingPreferenceStatus>().notNull(),
  source: text('source').$type<MarketingPreferenceSource>().notNull(),
  consentId: uuid('consent_id'),
  recordedBy: uuid('recorded_by'),
  recordedAt: tstz('recorded_at').notNull().defaultNow(),
  note: text('note'),
  evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
});

export const marketingInsightSnoozes = pgTable('marketing_insight_snoozes', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  insightKey: text('insight_key').notNull(),
  snoozedUntil: tstz('snoozed_until').notNull(),
  reason: text('reason'),
});

export const marketingAiRuns = pgTable('marketing_ai_runs', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  kind: text('kind').$type<'narrative' | 'campaign_draft'>().notNull(),
  status: text('status').$type<'completed' | 'failed'>().notNull(),
  campaignId: uuid('campaign_id'),
  requestedBy: uuid('requested_by').notNull(),
  acceptedMaxCents: bigint('accepted_max_cents', { mode: 'number' }).notNull(),
  outputCiphertext: text('output_ciphertext'),
  model: text('model'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  errorCode: text('error_code'),
});

export const marketingSegments = pgTable('marketing_segments', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  name: text('name').notNull(),
  description: text('description'),
  filters: jsonb('filters').$type<Record<string, unknown>>().notNull(),
  lastCount: integer('last_count'),
  lastEligible: jsonb('last_eligible').$type<Record<string, number>>(),
  lastCountedAt: tstz('last_counted_at'),
});

export const marketingCampaigns = pgTable('marketing_campaigns', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  segmentId: uuid('segment_id').notNull(),
  name: text('name').notNull(),
  channel: text('channel').$type<MarketingChannel>().notNull(),
  status: text('status').$type<CampaignStatus>().notNull().default('draft'),
  templateKey: text('template_key'),
  templateParams: jsonb('template_params').$type<string[]>().notNull().default([]),
  emailSubject: text('email_subject'),
  emailBody: text('email_body'),
  contentHash: char('content_hash', { length: 64 }).notNull(),
  aiAssisted: boolean('ai_assisted').notNull().default(false),
  aiRunId: uuid('ai_run_id'),
  scheduledAt: tstz('scheduled_at'),
  submittedAt: tstz('submitted_at'),
  submittedBy: uuid('submitted_by'),
  returnedAt: tstz('returned_at'),
  returnedBy: uuid('returned_by'),
  returnReason: text('return_reason'),
  confirmedAt: tstz('confirmed_at'),
  confirmedBy: uuid('confirmed_by'),
  estimate: jsonb('estimate').$type<CampaignEstimateSnapshot>(),
  approvedAmountCents: bigint('approved_amount_cents', { mode: 'number' }),
  approvedCurrency: char('approved_currency', { length: 3 }),
  recipientsTotal: integer('recipients_total').notNull().default(0),
  startedAt: tstz('started_at'),
  completedAt: tstz('completed_at'),
  pausedAt: tstz('paused_at'),
  pausedReason: text('paused_reason'),
  stoppedAt: tstz('stopped_at'),
  stoppedBy: uuid('stopped_by'),
  stopReason: text('stop_reason'),
  lastDispatchAt: tstz('last_dispatch_at'),
});

export const marketingCampaignRecipients = pgTable('marketing_campaign_recipients', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  campaignId: uuid('campaign_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  channel: text('channel').$type<MarketingChannel>().notNull(),
  status: text('status').$type<RecipientStatus>().notNull().default('pending'),
  reason: text('reason'),
  messageId: uuid('message_id'),
  conversationId: uuid('conversation_id'),
  queuedAt: tstz('queued_at'),
});
