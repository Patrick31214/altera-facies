// Build 2 · Anamnesis forms, answers and LGPD export/correction: Drizzle tables (mirror of this module's migrations).
import { boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz, type Locale } from './_common';

/** Migration 0220. */
export type AnamnesisQuestionKind = 'yes_no' | 'text' | 'long_text' | 'single' | 'multi' | 'number' | 'date';

/** An alert the answer raises on the patient (allergy, contraindication…) when it matches. */
export interface AnamnesisAlertRule {
  /** The answer that raises the alert: `true` for yes/no, an option id for choices. */
  when: boolean | string;
  kind: 'allergy' | 'contraindication' | 'condition' | 'medication';
  severity: 'low' | 'moderate' | 'high' | 'critical';
  /** Product kinds or substances the alert blocks (e.g. ["lidocaine"]). */
  blocks?: string[];
  /** Summary flag set in the patient header (e.g. "allergies", "anticoagulants", "pregnant"). */
  flag?: string;
}

export interface AnamnesisQuestion {
  id: string;
  kind: AnamnesisQuestionKind;
  label: string;
  help?: string;
  required: boolean;
  options?: { id: string; label: string }[];
  /** A details question shown when the answer matches (e.g. "Quais?" after "Sim"). */
  details?: { when: boolean | string; label: string };
  alert?: AnamnesisAlertRule;
  /** Header flag recorded with the answer, whatever it is (e.g. "allergies"), when no alert applies. */
  flag?: string;
}

export interface AnamnesisSection {
  id: string;
  title: string;
  questions: AnamnesisQuestion[];
}

export type AnamnesisVersionStatus = 'draft' | 'published' | 'superseded' | 'discarded';
export type AnamnesisResponseStatus = 'draft' | 'completed' | 'superseded';

export const anamnesisForms = pgTable('anamnesis_forms', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  templateKey: text('template_key'),
  name: text('name').notNull(),
  publishedVersionId: uuid('published_version_id'),
  latestVersionId: uuid('latest_version_id'),
  isDefault: boolean('is_default').notNull().default(false),
});

export const anamnesisFormVersions = pgTable('anamnesis_form_versions', {
  ...standardColumns(),
  formId: uuid('form_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  number: integer('number').notNull(),
  status: text('status').$type<AnamnesisVersionStatus>().notNull().default('draft'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  sections: jsonb('sections').$type<AnamnesisSection[]>().notNull(),
  contentHash: char('content_hash', { length: 64 }).notNull(),
  publishedAt: tstz('published_at'),
  publishedBy: uuid('published_by'),
});

export const anamnesisResponses = pgTable('anamnesis_responses', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id').notNull(),
  formId: uuid('form_id').notNull(),
  formVersionId: uuid('form_version_id').notNull(),
  sessionId: uuid('session_id'),
  status: text('status').$type<AnamnesisResponseStatus>().notNull().default('draft'),
  source: text('source').$type<'staff' | 'portal'>().notNull().default('staff'),
  answersCiphertext: text('answers_ciphertext').notNull(),
  flags: jsonb('flags').$type<Record<string, boolean>>().notNull().default({}),
  answeredCount: integer('answered_count').notNull().default(0),
  requiredMissing: integer('required_missing').notNull().default(0),
  completedAt: tstz('completed_at'),
  completedBy: uuid('completed_by'),
  supersedesId: uuid('supersedes_id'),
  correctionReason: text('correction_reason'),
});
