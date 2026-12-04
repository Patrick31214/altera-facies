// Build 2 · LGPD: data export, correction and deletion requests: Drizzle tables (mirror of migration 0295).
import { bigint, char, integer, jsonb, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type LgpdRequestKind = 'export' | 'correction' | 'deletion';
export type LgpdRequestStatus = 'open' | 'in_review' | 'completed' | 'rejected' | 'cancelled';
export type LgpdSection = 'identity' | 'contact' | 'address' | 'anamnesis' | 'clinical_record' | 'other';
export type LgpdLegalBasis = 'legal_retention' | 'regular_exercise_of_rights' | 'health_protection' | 'consent_withdrawn' | 'not_applicable' | 'other';
export type LgpdExportStatus = 'queued' | 'building' | 'ready' | 'failed' | 'expired';

export const lgpdSettings = pgTable('lgpd_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  dpoName: text('dpo_name'),
  dpoEmail: text('dpo_email'),
  dpoPhone: text('dpo_phone'),
  dpoNotes: text('dpo_notes'),
  privacyPolicyUrl: text('privacy_policy_url'),
  responseDays: integer('response_days').notNull().default(15),
  exportTtlDays: integer('export_ttl_days').notNull().default(7),
});

export const lgpdRequests = pgTable('lgpd_requests', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind').$type<LgpdRequestKind>().notNull(),
  status: text('status').$type<LgpdRequestStatus>().notNull().default('open'),
  source: text('source').$type<'portal' | 'staff'>().notNull(),
  requestedByAccount: uuid('requested_by_account'),
  requestedByUser: uuid('requested_by_user'),
  staffReason: text('staff_reason'),
  section: text('section').$type<LgpdSection>(),
  detailsCiphertext: text('details_ciphertext'),
  attachmentObjectId: uuid('attachment_object_id'),
  dueAt: tstz('due_at').notNull(),
  assignedTo: uuid('assigned_to'),
  assignedAt: tstz('assigned_at'),
  decidedAt: tstz('decided_at'),
  decidedBy: uuid('decided_by'),
  decisionCiphertext: text('decision_ciphertext'),
  legalBasis: text('legal_basis').$type<LgpdLegalBasis>(),
  appliedFields: text('applied_fields').array().notNull().default([]),
  appliedCiphertext: text('applied_ciphertext'),
  escalationLevel: smallint('escalation_level').notNull().default(0),
  lastEscalatedAt: tstz('last_escalated_at'),
});

export const lgpdExports = pgTable('lgpd_exports', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  requestId: uuid('request_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  status: text('status').$type<LgpdExportStatus>().notNull().default('queued'),
  objectKey: text('object_key'),
  dekCiphertext: text('dek_ciphertext'),
  iv: bytea('iv'),
  authTag: bytea('auth_tag'),
  byteSize: bigint('byte_size', { mode: 'number' }),
  sha256: char('sha256', { length: 64 }),
  fileCount: integer('file_count'),
  contents: jsonb('contents').$type<Record<string, number>>().notNull().default({}),
  attempts: integer('attempts').notNull().default(0),
  failure: text('failure'),
  readyAt: tstz('ready_at'),
  expiresAt: tstz('expires_at'),
  purgedAt: tstz('purged_at'),
  downloads: integer('downloads').notNull().default(0),
  lastDownloadedAt: tstz('last_downloaded_at'),
});
