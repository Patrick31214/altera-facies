// Build 2 · Voice Clinic: speech-to-text and record structuring: Drizzle tables (mirror of migration 0270).
import { bigint, boolean, char, integer, numeric, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz, type Locale } from './_common';

export type VoiceSegmentStatus = 'queued' | 'transcribing' | 'transcribed' | 'failed';

export const voiceDictations = pgTable('voice_dictations', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  userId: uuid('user_id').notNull(),
  patientId: uuid('patient_id'),
  sessionId: uuid('session_id'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  transcriptCiphertext: text('transcript_ciphertext'),
  transcriptEdited: boolean('transcript_edited').notNull().default(false),
  audioSeconds: numeric('audio_seconds', { precision: 10, scale: 2 }).notNull().default('0'),
  segmentCount: integer('segment_count').notNull().default(0),
  draftCiphertext: text('draft_ciphertext'),
  structuredAt: tstz('structured_at'),
  recordId: uuid('record_id'),
});

export const voiceDictationSegments = pgTable('voice_dictation_segments', {
  ...standardColumns(),
  dictationId: uuid('dictation_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  position: integer('position').notNull(),
  objectId: uuid('object_id').notNull(),
  status: text('status').$type<VoiceSegmentStatus>().notNull().default('queued'),
  failureCode: text('failure_code'),
  attempts: integer('attempts').notNull().default(0),
  transcriptCiphertext: text('transcript_ciphertext'),
  language: text('language'),
  durationSeconds: numeric('duration_seconds', { precision: 10, scale: 2 }),
  speechSeconds: numeric('speech_seconds', { precision: 10, scale: 2 }),
  model: text('model'),
  processingMs: integer('processing_ms'),
  transcribedAt: tstz('transcribed_at'),
  meteredKey: text('metered_key'),
  audioSha256: char('audio_sha256', { length: 64 }),
  audioByteSize: bigint('audio_byte_size', { mode: 'number' }),
  audioContentType: text('audio_content_type'),
  audioDeletedAt: tstz('audio_deleted_at'),
});
