// Build 2 · Emergency Assist: protocols, referral contacts, incidents: Drizzle tables (mirror of migration 0271).
import { boolean, char, integer, jsonb, numeric, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz, type Locale } from './_common';

export type EmergencyStepKind = 'action' | 'assessment' | 'protocol_review' | 'stock_check' | 'referral_call';

/** One step of a protocol (the iPhone app's EmergencyProtocol.Step plus the web's extras). */
export interface EmergencyStep {
  id: string;
  kind: EmergencyStepKind;
  title: string;
  detail: string | null;
  instructions: string[];
  /** The step records a dose given (product kind), e.g. hyaluronidase. */
  records?: { kind: 'dose'; productKind: string } | null;
  critical?: boolean;
  /** Reassess every N seconds (shown as a countdown). */
  repeatEverySeconds?: number | null;
}

export type EmergencyVersionStatus = 'draft' | 'approved' | 'superseded' | 'discarded';
export type EmergencyContactKind = 'emergency_service' | 'hospital' | 'specialist' | 'other';
export type EmergencyEventKind = 'started' | 'step_completed' | 'step_reopened' | 'note' | 'photo_attached' | 'call_started' | 'dose_given' | 'acknowledged' | 'escalated' | 'ended';

export interface EmergencyDose {
  productId: string | null;
  productName: string | null;
  lotId: string | null;
  lotCode: string | null;
  quantity: number;
  unit: 'U' | 'ml' | 'vial';
  stock: 'deducted' | 'not_deducted';
  reason?: string | null;
}

export const emergencyProtocols = pgTable('emergency_protocols', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  templateKey: text('template_key'),
  position: integer('position').notNull().default(0),
  approvedVersionId: uuid('approved_version_id'),
  latestVersionId: uuid('latest_version_id'),
});

export const emergencyProtocolVersions = pgTable('emergency_protocol_versions', {
  ...standardColumns(),
  protocolId: uuid('protocol_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  number: integer('number').notNull(),
  status: text('status').$type<EmergencyVersionStatus>().notNull().default('draft'),
  title: text('title').notNull(),
  summary: text('summary'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  steps: jsonb('steps').$type<EmergencyStep[]>().notNull(),
  referencesText: text('references_text'),
  templateKey: text('template_key'),
  templateVersion: integer('template_version'),
  contentHash: char('content_hash', { length: 64 }).notNull(),
  approvedAt: tstz('approved_at'),
  approvedBy: uuid('approved_by'),
  approvalNote: text('approval_note'),
});

export const emergencyReferralContacts = pgTable('emergency_referral_contacts', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  kind: text('kind').$type<EmergencyContactKind>().notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  phone: text('phone').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  notes: text('notes'),
  position: integer('position').notNull().default(0),
});

export const emergencySettings = pgTable('emergency_settings', {
  ...standardColumns(),
  clinicId: uuid('clinic_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  responderUserIds: uuid('responder_user_ids').array().notNull().default([]),
  escalationMinutes: integer('escalation_minutes').notNull().default(3),
});

export const emergencyIncidents = pgTable('emergency_incidents', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  protocolId: uuid('protocol_id').notNull(),
  protocolVersionId: uuid('protocol_version_id').notNull(),
  protocolVersion: text('protocol_version').notNull(),
  patientId: uuid('patient_id'),
  sessionId: uuid('session_id'),
  startedAt: tstz('started_at').notNull(),
  startedBy: uuid('started_by').notNull(),
  contextCiphertext: text('context_ciphertext'),
  headerHash: char('header_hash', { length: 64 }).notNull(),
  status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
  acknowledgedAt: tstz('acknowledged_at'),
  acknowledgedBy: uuid('acknowledged_by'),
  escalationLevel: integer('escalation_level').notNull().default(0),
  lastEscalatedAt: tstz('last_escalated_at'),
  closedAt: tstz('closed_at'),
  closedBy: uuid('closed_by'),
  outcome: text('outcome').$type<'resolved' | 'referred' | 'transferred' | 'other'>(),
  outcomeNoteCiphertext: text('outcome_note_ciphertext'),
  eventCount: integer('event_count').notNull().default(0),
  lastEventAt: tstz('last_event_at'),
  source: text('source').$type<'web' | 'ios'>().notNull().default('web'),
});

export const emergencyIncidentEvents = pgTable('emergency_incident_events', {
  ...standardColumns(),
  incidentId: uuid('incident_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind').$type<EmergencyEventKind>().notNull(),
  stepId: text('step_id'),
  occurredAt: tstz('occurred_at').notNull(),
  elapsedSeconds: numeric('elapsed_seconds', { precision: 12, scale: 3 }).notNull(),
  noteCiphertext: text('note_ciphertext'),
  recordedBy: uuid('recorded_by'),
  receivedBy: uuid('received_by'),
  dose: jsonb('dose').$type<EmergencyDose>(),
  stockMovementId: uuid('stock_movement_id'),
  objectId: uuid('object_id'),
  contactId: uuid('contact_id'),
  source: text('source').$type<'web' | 'ios' | 'system'>().notNull().default('web'),
  receivedAt: tstz('received_at').notNull().defaultNow(),
});
