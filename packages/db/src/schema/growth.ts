import { bigint, boolean, char, date, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

/** Build 4 — growth: pre-launch content, waitlist, analytics, leads, agents, queues (migration 0140). */
export type SiteLocale = 'pt-BR' | 'en' | 'es';
export type WaitlistStatus = 'pending' | 'confirmed' | 'invited' | 'converted' | 'unsubscribed' | 'erased';
export type LeadStage = 'new' | 'contacted' | 'demo_scheduled' | 'demo_done' | 'trial' | 'won' | 'lost';
export type WorkQueue = 'lead_contact' | 'demo_follow_up' | 'trial_follow_up' | 'waitlist_invite' | 'custom';

export const siteContents = pgTable('site_contents', {
  ...standardColumns(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  locale: text('locale').$type<SiteLocale>().notNull(),
  version: integer('version').notNull(),
  status: text('status').$type<'draft' | 'published' | 'archived'>().notNull().default('draft'),
  content: jsonb('content').$type<Record<string, unknown>>().notNull(),
  launchAt: tstz('launch_at'),
  note: text('note'),
  publishedAt: tstz('published_at'),
  publishedBy: uuid('published_by'),
});

export const waitlistEntries = pgTable('waitlist_entries', {
  ...standardColumns(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  locale: text('locale').$type<SiteLocale>().notNull(),
  emailCiphertext: text('email_ciphertext'),
  emailBidx: bytea('email_bidx'),
  nameCiphertext: text('name_ciphertext'),
  phoneCiphertext: text('phone_ciphertext'),
  profession: text('profession'),
  clinicName: text('clinic_name'),
  status: text('status').$type<WaitlistStatus>().notNull().default('pending'),
  signupSeq: bigint('signup_seq', { mode: 'number' }).notNull(),
  priorityScore: bigint('priority_score', { mode: 'number' }).notNull(),
  referralCode: text('referral_code').notNull(),
  referredById: uuid('referred_by_id'),
  referralsCount: integer('referrals_count').notNull().default(0),
  confirmTokenHash: bytea('confirm_token_hash'),
  unsubscribeTokenHash: bytea('unsubscribe_token_hash').notNull(),
  confirmationSentAt: tstz('confirmation_sent_at'),
  remindersSent: integer('reminders_sent').notNull().default(0),
  confirmedAt: tstz('confirmed_at'),
  invitedAt: tstz('invited_at'),
  unsubscribedAt: tstz('unsubscribed_at'),
  erasedAt: tstz('erased_at'),
  utm: jsonb('utm').$type<Record<string, string>>().notNull().default({}),
  ipHash: bytea('ip_hash'),
  leadId: uuid('lead_id'),
});

export const consentRecords = pgTable('consent_records', {
  id: uuid('id').primaryKey(),
  subjectType: text('subject_type').$type<'waitlist_entry' | 'lead'>().notNull(),
  subjectId: uuid('subject_id').notNull(),
  purpose: text('purpose').$type<'privacy' | 'marketing'>().notNull(),
  granted: boolean('granted').notNull(),
  textVersion: text('text_version').notNull(),
  locale: text('locale').notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  legalBasis: text('legal_basis').$type<'consent' | 'contract' | 'legitimate_interest'>().notNull(),
  source: text('source').$type<'site' | 'email_link' | 'founder' | 'system'>().notNull(),
  ipHash: bytea('ip_hash'),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
});

export const analyticsSalts = pgTable('analytics_salts', {
  day: date('day', { mode: 'string' }).primaryKey(),
  salt: bytea('salt').notNull(),
  createdAt: tstz('created_at').notNull().defaultNow(),
});

export type SiteEventType = 'pageview' | 'cta_click' | 'video_play' | 'form_start' | 'form_submit';

export const siteEvents = pgTable(
  'site_events',
  {
    id: uuid('id').notNull(),
    occurredAt: tstz('occurred_at').notNull().defaultNow(),
    type: text('type').$type<SiteEventType>().notNull(),
    path: text('path').notNull(),
    countryCode: char('country_code', { length: 2 }),
    locale: text('locale'),
    referrerHost: text('referrer_host'),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    sessionHash: bytea('session_hash').notNull(),
    visitorHash: bytea('visitor_hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.occurredAt] })],
);

export const siteMetricsDaily = pgTable(
  'site_metrics_daily',
  {
    day: date('day', { mode: 'string' }).notNull(),
    countryCode: text('country_code').notNull().default(''),
    locale: text('locale').notNull().default(''),
    utmSource: text('utm_source').notNull().default(''),
    utmCampaign: text('utm_campaign').notNull().default(''),
    pageviews: bigint('pageviews', { mode: 'number' }).notNull().default(0),
    sessions: bigint('sessions', { mode: 'number' }).notNull().default(0),
    visitors: bigint('visitors', { mode: 'number' }).notNull().default(0),
    ctaClicks: bigint('cta_clicks', { mode: 'number' }).notNull().default(0),
    videoPlays: bigint('video_plays', { mode: 'number' }).notNull().default(0),
    formStarts: bigint('form_starts', { mode: 'number' }).notNull().default(0),
    formSubmits: bigint('form_submits', { mode: 'number' }).notNull().default(0),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.countryCode, t.locale, t.utmSource, t.utmCampaign] })],
);

export const salesAgents = pgTable('sales_agents', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  kind: text('kind').$type<'autonomous' | 'employee'>().notNull(),
  level: text('level').$type<'manager' | 'lead' | 'agent'>().notNull().default('agent'),
  managerUserId: uuid('manager_user_id'),
  countries: text('countries').array().notNull().default([]),
  region: text('region'),
  commissionBp: integer('commission_bp').notNull().default(0),
  commissionMonths: integer('commission_months').notNull().default(12),
  status: text('status').$type<'active' | 'paused'>().notNull().default('active'),
  demoOrganizationId: uuid('demo_organization_id'),
  // Where the agent's commissions are paid (0160): tax data and a Pix key, or a Stripe account.
  payoutCountryCode: char('payout_country_code', { length: 2 }),
  legalName: text('legal_name'),
  taxIdType: text('tax_id_type'),
  taxIdCiphertext: text('tax_id_ciphertext'),
  taxIdBidx: bytea('tax_id_bidx'),
  pixKeyType: text('pix_key_type').$type<'cpf' | 'cnpj' | 'email' | 'phone' | 'random'>(),
  pixKeyCiphertext: text('pix_key_ciphertext'),
  pixKeyHint: text('pix_key_hint'),
  payoutAccountId: uuid('payout_account_id'),
  payoutUpdatedAt: tstz('payout_updated_at'),
  payoutUpdatedBy: uuid('payout_updated_by'),
});

export type LeadSource = 'waitlist' | 'site' | 'manual' | 'import' | 'referral';
export type LostReason = 'price' | 'timing' | 'competitor' | 'no_fit' | 'no_response' | 'other';

export const leads = pgTable('leads', {
  ...standardColumns(),
  source: text('source').$type<LeadSource>().notNull(),
  waitlistEntryId: uuid('waitlist_entry_id'),
  countryCode: char('country_code', { length: 2 }).notNull(),
  locale: text('locale').notNull().default('pt-BR'),
  nameCiphertext: text('name_ciphertext').notNull(),
  emailCiphertext: text('email_ciphertext'),
  emailBidx: bytea('email_bidx'),
  phoneCiphertext: text('phone_ciphertext'),
  phoneBidx: bytea('phone_bidx'),
  clinicName: text('clinic_name'),
  profession: text('profession'),
  stage: text('stage').$type<LeadStage>().notNull().default('new'),
  lostReason: text('lost_reason').$type<LostReason>(),
  lostNote: text('lost_note'),
  ownerUserId: uuid('owner_user_id'),
  organizationId: uuid('organization_id'),
  subscriptionId: uuid('subscription_id'),
  nextAction: text('next_action'),
  nextActionDueAt: tstz('next_action_due_at'),
  demoAt: tstz('demo_at'),
  wonAt: tstz('won_at'),
  lostAt: tstz('lost_at'),
  mrrCents: bigint('mrr_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
});

export type LeadActivityKind = 'note' | 'call' | 'email' | 'whatsapp' | 'meeting' | 'demo' | 'stage_change' | 'assignment' | 'trial';

export const leadActivities = pgTable('lead_activities', {
  ...standardColumns(),
  leadId: uuid('lead_id').notNull(),
  kind: text('kind').$type<LeadActivityKind>().notNull(),
  body: text('body'),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  actorUserId: uuid('actor_user_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
});

export const salesTargets = pgTable('sales_targets', {
  ...standardColumns(),
  agentId: uuid('agent_id').notNull(),
  periodStart: date('period_start', { mode: 'string' }).notNull(),
  periodEnd: date('period_end', { mode: 'string' }).notNull(),
  metric: text('metric').$type<'conversions' | 'demos' | 'mrr_cents'>().notNull(),
  target: bigint('target', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }),
});

export const salesCommissions = pgTable('sales_commissions', {
  id: uuid('id').primaryKey(),
  agentId: uuid('agent_id').notNull(),
  leadId: uuid('lead_id'),
  organizationId: uuid('organization_id'),
  invoiceRef: text('invoice_ref'),
  kind: text('kind').$type<'accrual' | 'reversal' | 'adjustment'>().notNull(),
  baseCents: bigint('base_cents', { mode: 'number' }).notNull(),
  rateBp: integer('rate_bp').notNull().default(0),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  reason: text('reason'),
  idempotencyKey: text('idempotency_key').notNull(),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const salesPayoutItems = pgTable('sales_payout_items', {
  id: uuid('id').primaryKey(),
  payoutId: uuid('payout_id').notNull(),
  commissionId: uuid('commission_id').notNull(),
  createdAt: tstz('created_at').notNull().defaultNow(),
});

export const workQueueSettings = pgTable('work_queue_settings', {
  ...standardColumns(),
  queue: text('queue').$type<WorkQueue>().notNull(),
  slaMinutes: integer('sla_minutes').notNull(),
  warnMinutes: integer('warn_minutes').notNull(),
  escalate: boolean('escalate').notNull().default(true),
});

export const workQueueItems = pgTable('work_queue_items', {
  ...standardColumns(),
  queue: text('queue').$type<WorkQueue>().notNull(),
  subjectType: text('subject_type').$type<'lead' | 'waitlist_entry' | 'none'>().notNull(),
  subjectId: uuid('subject_id'),
  title: text('title').notNull(),
  assigneeUserId: uuid('assignee_user_id'),
  dueAt: tstz('due_at').notNull(),
  status: text('status').$type<'open' | 'done' | 'canceled'>().notNull().default('open'),
  warnedAt: tstz('warned_at'),
  breachedAt: tstz('breached_at'),
  escalatedToUserId: uuid('escalated_to_user_id'),
  escalatedAt: tstz('escalated_at'),
  doneAt: tstz('done_at'),
  doneBy: uuid('done_by'),
});

export const temporaryAccessLinks = pgTable('temporary_access_links', {
  ...standardColumns(),
  invitationId: uuid('invitation_id').notNull(),
  name: text('name').notNull(),
  phoneCiphertext: text('phone_ciphertext'),
  permissions: text('permissions').array().notNull(),
  accessExpiresAt: tstz('access_expires_at').notNull(),
  revokedAt: tstz('revoked_at'),
  revokedBy: uuid('revoked_by'),
});

/** Network notifications created outside an action, published after their transaction ends (0161). */
export const networkNotificationOutbox = pgTable('network_notification_outbox', {
  ...standardColumns(),
  notificationId: uuid('notification_id').notNull(),
  userId: uuid('user_id').notNull(),
  dispatchedAt: tstz('dispatched_at'),
  attempts: integer('attempts').notNull().default(0),
});
