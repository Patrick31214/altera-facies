import { sql } from 'drizzle-orm';
import { bigint, boolean, customType, integer, jsonb, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz, type Locale } from './_common';

/** Build 4 — support center and help (migration 0150). */
export type SupportPriority = 'low' | 'normal' | 'high' | 'urgent';
export type SupportStatus = 'open' | 'pending_customer' | 'pending_internal' | 'resolved' | 'closed';
export type SupportChannel = 'app' | 'whatsapp' | 'chat' | 'email' | 'phone';
export type LocalizedName = Record<Locale, string>;

const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => 'tsvector' });

export const supportCategories = pgTable('support_categories', {
  ...standardColumns(),
  key: text('key').notNull(),
  name: jsonb('name').$type<LocalizedName>().notNull(),
  description: jsonb('description').$type<LocalizedName | null>(),
  defaultPriority: text('default_priority').$type<SupportPriority>().notNull().default('normal'),
  displayOrder: integer('display_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
});

export const supportSlaPolicies = pgTable('support_sla_policies', {
  ...standardColumns(),
  priority: text('priority').$type<SupportPriority>().notNull(),
  firstResponseMinutes: integer('first_response_minutes').notNull(),
  resolutionMinutes: integer('resolution_minutes').notNull(),
  businessHours: boolean('business_hours').notNull().default(false),
});

export const supportAgents = pgTable('support_agents', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  status: text('status').$type<'available' | 'paused' | 'offline'>().notNull().default('available'),
  level: text('level').$type<'agent' | 'lead' | 'manager'>().notNull().default('agent'),
  leadUserId: uuid('lead_user_id'),
  maxOpen: integer('max_open').notNull().default(20),
  lastAssignedAt: tstz('last_assigned_at'),
});

export interface SupportAttachment {
  /** The file in the platform's object storage (stored_objects); absent for metadata-only entries. */
  objectId?: string | null;
  name: string;
  size: number;
  type: string;
}

export const supportTickets = pgTable('support_tickets', {
  ...standardColumns(),
  number: bigint('number', { mode: 'number' }).notNull().default(sql`nextval('support_ticket_number_seq')`),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  requesterUserId: uuid('requester_user_id'),
  channel: text('channel').$type<SupportChannel>().notNull(),
  categoryId: uuid('category_id'),
  priority: text('priority').$type<SupportPriority>().notNull().default('normal'),
  status: text('status').$type<SupportStatus>().notNull().default('open'),
  subject: text('subject').notNull(),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  assigneeUserId: uuid('assignee_user_id'),
  assignedAt: tstz('assigned_at'),
  escalationLevel: integer('escalation_level').notNull().default(0),
  escalatedAt: tstz('escalated_at'),
  escalatedBy: uuid('escalated_by'),
  firstResponseDueAt: tstz('first_response_due_at').notNull(),
  firstRespondedAt: tstz('first_responded_at'),
  firstResponseBreachedAt: tstz('first_response_breached_at'),
  resolutionDueAt: tstz('resolution_due_at').notNull(),
  resolutionBreachedAt: tstz('resolution_breached_at'),
  resolvedAt: tstz('resolved_at'),
  closedAt: tstz('closed_at'),
  reopenedCount: integer('reopened_count').notNull().default(0),
  lastCustomerMessageAt: tstz('last_customer_message_at'),
  lastAgentMessageAt: tstz('last_agent_message_at'),
  awaiting: text('awaiting').$type<'agent' | 'customer' | 'none'>().notNull().default('agent'),
  satisfactionScore: smallint('satisfaction_score'),
  satisfactionCommentCiphertext: text('satisfaction_comment_ciphertext'),
  ratedAt: tstz('rated_at'),
  context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
  diagnostics: text('diagnostics').array().notNull().default([]),
  attachments: jsonb('attachments').$type<SupportAttachment[]>().notNull().default([]),
  externalRef: text('external_ref'),
});

export const supportMessages = pgTable('support_messages', {
  ...standardColumns(),
  ticketId: uuid('ticket_id').notNull(),
  organizationId: uuid('organization_id'),
  authorType: text('author_type').$type<'customer' | 'agent' | 'system'>().notNull(),
  authorUserId: uuid('author_user_id'),
  visibility: text('visibility').$type<'public' | 'internal'>().notNull().default('public'),
  bodyCiphertext: text('body_ciphertext').notNull(),
  macroId: uuid('macro_id'),
  suggestionId: uuid('suggestion_id'),
  attachments: jsonb('attachments').$type<SupportAttachment[]>().notNull().default([]),
});

export const supportMacros = pgTable('support_macros', {
  ...standardColumns(),
  name: text('name').notNull(),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  body: text('body').notNull(),
  categoryId: uuid('category_id'),
  setStatus: text('set_status').$type<'pending_customer' | 'resolved'>(),
  usageCount: integer('usage_count').notNull().default(0),
});

export const helpArticles = pgTable('help_articles', {
  ...standardColumns(),
  slug: text('slug').notNull(),
  categoryId: uuid('category_id'),
  audience: text('audience').$type<'public' | 'in_app' | 'both'>().notNull().default('both'),
  position: integer('position').notNull().default(0),
  viewCount: bigint('view_count', { mode: 'number' }).notNull().default(0),
});

export const helpArticleVersions = pgTable('help_article_versions', {
  ...standardColumns(),
  articleId: uuid('article_id').notNull(),
  locale: text('locale').$type<Locale>().notNull(),
  version: integer('version').notNull(),
  status: text('status').$type<'draft' | 'published' | 'superseded'>().notNull().default('draft'),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  body: text('body').notNull(),
  publishedAt: tstz('published_at'),
  publishedBy: uuid('published_by'),
  searchVector: tsvector('search_vector').generatedAlwaysAs(sql`to_tsvector(case locale when 'pt-BR' then 'portuguese'::regconfig when 'es' then 'spanish'::regconfig else 'english'::regconfig end, title || ' ' || summary || ' ' || body)`),
});

export const supportReplySuggestions = pgTable('support_reply_suggestions', {
  ...standardColumns(),
  ticketId: uuid('ticket_id').notNull(),
  organizationId: uuid('organization_id'),
  status: text('status').$type<'requested' | 'suggested' | 'approved' | 'edited' | 'discarded' | 'failed'>().notNull().default('requested'),
  trigger: text('trigger').$type<'human' | 'rule'>().notNull().default('human'),
  requestedBy: uuid('requested_by'),
  bodyCiphertext: text('body_ciphertext'),
  articleId: uuid('article_id'),
  model: text('model'),
  credits: integer('credits').notNull().default(0),
  failureCode: text('failure_code'),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  messageId: uuid('message_id'),
});

export const helpTourProgress = pgTable('help_tour_progress', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  tourKey: text('tour_key').notNull(),
  step: integer('step').notNull().default(0),
  skippedAt: tstz('skipped_at'),
  completedAt: tstz('completed_at'),
});
