// Build 2 · Care AI follow-up from day 0 to day 5: Drizzle tables (mirror of migration 0251).
import { bigint, boolean, integer, jsonb, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

export type CareStepKind = 'instructions' | 'checkin';
export type CarePlanStatus =
  'pending_signature' | 'starting' | 'active' | 'completed' | 'cancelled' | 'no_consent' | 'expired';
export type CareCheckinStatus =
  'scheduled' | 'sending' | 'sent' | 'answered' | 'skipped' | 'failed' | 'cancelled';
export type CareLevel = 'ok' | 'attention' | 'urgent';
export type CareAlertLevel = 'none' | 'attention' | 'urgent';
export type CareAssessmentSource = 'ai' | 'rule' | 'photo' | 'fallback';

export interface CareStep {
  readonly id: string;
  readonly day: number;
  /** Local time in the clinic's time zone ("HH:MM"); day 0 steps may use "now". */
  readonly time: string;
  readonly kind: CareStepKind;
  readonly text: string;
  readonly quickReplies: string[];
  readonly askPhoto: boolean;
  /** The WhatsApp template used when the 24-hour window is closed. */
  readonly templateKey: string | null;
}

export interface RedFlagRule {
  readonly category: string;
  readonly keywords: string[];
}

export interface ProtocolSnapshot {
  readonly key: string;
  readonly name: string;
  readonly steps: CareStep[];
  readonly redFlagRules: RedFlagRule[];
  readonly holdingMessage: string;
  readonly okReply: string;
  readonly attentionReply: string;
  readonly photoReply: string;
  readonly ackMinutes: number;
  readonly aiTriage: boolean;
}

export const careProtocols = pgTable('care_protocols', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  procedureCategories: text('procedure_categories').array().notNull().default([]),
  productKinds: text('product_kinds').array().notNull().default([]),
  active: boolean('active').notNull().default(true),
  steps: jsonb('steps').$type<CareStep[]>().notNull().default([]),
  redFlagRules: jsonb('red_flag_rules').$type<RedFlagRule[]>().notNull().default([]),
  holdingMessage: text('holding_message').notNull(),
  okReply: text('ok_reply').notNull(),
  attentionReply: text('attention_reply').notNull(),
  photoReply: text('photo_reply').notNull(),
  ackMinutes: integer('ack_minutes').notNull().default(10),
  aiTriage: boolean('ai_triage').notNull().default(true),
  version: integer('version').notNull().default(1),
});

export const carePlans = pgTable('care_plans', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  recordId: uuid('record_id').notNull(),
  sessionId: uuid('session_id'),
  protocolId: uuid('protocol_id').notNull(),
  protocolVersion: integer('protocol_version').notNull(),
  protocolSnapshot: jsonb('protocol_snapshot').$type<ProtocolSnapshot>().notNull(),
  responsibleUserId: uuid('responsible_user_id').notNull(),
  status: text('status').$type<CarePlanStatus>().notNull().default('pending_signature'),
  procedureAt: tstz('procedure_at').notNull(),
  activatedAt: tstz('activated_at'),
  materializedAt: tstz('materialized_at'),
  completedAt: tstz('completed_at'),
  cancelledAt: tstz('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  conversationId: uuid('conversation_id'),
  alertLevel: text('alert_level').$type<CareAlertLevel>().notNull().default('none'),
  openAlerts: integer('open_alerts').notNull().default(0),
  lastReplyAt: tstz('last_reply_at'),
  nextCheckinAt: tstz('next_checkin_at'),
});

export const careCheckins = pgTable('care_checkins', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  planId: uuid('plan_id').notNull(),
  stepId: text('step_id').notNull(),
  day: smallint('day').notNull(),
  kind: text('kind').$type<CareStepKind>().notNull(),
  scheduledAt: tstz('scheduled_at').notNull(),
  status: text('status').$type<CareCheckinStatus>().notNull().default('scheduled'),
  messageId: uuid('message_id'),
  channel: text('channel'),
  sentAt: tstz('sent_at'),
  answeredAt: tstz('answered_at'),
  skipReason: text('skip_reason'),
  attempts: integer('attempts').notNull().default(0),
});

export const careAssessments = pgTable('care_assessments', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  planId: uuid('plan_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  messageId: uuid('message_id'),
  checkinId: uuid('checkin_id'),
  level: text('level').$type<CareLevel>().notNull(),
  categories: text('categories').array().notNull().default([]),
  source: text('source').$type<CareAssessmentSource>().notNull(),
  explanationCiphertext: text('explanation_ciphertext'),
  model: text('model'),
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  status: text('status').$type<'open' | 'acknowledged' | 'resolved'>().notNull().default('open'),
  assignedUserId: uuid('assigned_user_id'),
  escalationLevel: smallint('escalation_level').notNull().default(0),
  escalatedAt: tstz('escalated_at'),
  nextEscalationAt: tstz('next_escalation_at'),
  acknowledgedBy: uuid('acknowledged_by'),
  acknowledgedAt: tstz('acknowledged_at'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: tstz('resolved_at'),
  resolutionCiphertext: text('resolution_ciphertext'),
  holdingMessageId: uuid('holding_message_id'),
});
