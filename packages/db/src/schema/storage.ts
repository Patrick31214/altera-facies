import { bigint, boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type StoredObjectStatus = 'processing' | 'available' | 'quarantined' | 'rejected';

/** One stored variant of a file (AVIF/WebP derivatives of images), envelope-encrypted like its original. */
export interface StoredDerivative {
  readonly variant: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly iv: string | null;
  readonly authTag: string | null;
}

export const storedObjects = pgTable('stored_objects', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  kind: text('kind').notNull(),
  clinical: boolean('clinical').notNull().default(false),
  status: text('status').$type<StoredObjectStatus>().notNull().default('processing'),
  rejectionReason: text('rejection_reason'),
  objectKey: text('object_key').notNull(),
  declaredContentType: text('declared_content_type').notNull(),
  contentType: text('content_type'),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  sha256: char('sha256', { length: 64 }).notNull(),
  dekCiphertext: text('dek_ciphertext'),
  iv: bytea('iv'),
  authTag: bytea('auth_tag'),
  storedByteSize: bigint('stored_byte_size', { mode: 'number' }),
  scanEngine: text('scan_engine'),
  scanResult: text('scan_result'),
  scannedAt: tstz('scanned_at'),
  width: integer('width'),
  height: integer('height'),
  durationMs: integer('duration_ms'),
  metadataStripped: boolean('metadata_stripped').notNull().default(false),
  derivatives: jsonb('derivatives').$type<StoredDerivative[]>().notNull().default([]),
  metadata: jsonb('metadata').$type<Record<string, string>>().notNull().default({}),
  ownerType: text('owner_type'),
  ownerId: uuid('owner_id'),
  patientId: uuid('patient_id'),
  uploadId: uuid('upload_id'),
});

export type UploadState = 'open' | 'completing' | 'completed' | 'expired' | 'failed';

export const uploads = pgTable('uploads', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  userId: uuid('user_id').notNull(),
  kind: text('kind').notNull(),
  patientId: uuid('patient_id'),
  sessionId: uuid('session_id'),
  declaredContentType: text('declared_content_type').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  sha256: char('sha256', { length: 64 }).notNull(),
  partSize: bigint('part_size', { mode: 'number' }).notNull(),
  partCount: integer('part_count').notNull(),
  metadata: jsonb('metadata').$type<Record<string, string>>().notNull().default({}),
  state: text('state').$type<UploadState>().notNull().default('open'),
  failureCode: text('failure_code'),
  stagingPrefix: text('staging_prefix').notNull(),
  objectId: uuid('object_id'),
  expiresAt: tstz('expires_at').notNull(),
  completedAt: tstz('completed_at'),
});

export const uploadParts = pgTable('upload_parts', {
  ...standardColumns(),
  uploadId: uuid('upload_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  partNumber: integer('part_number').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  sha256: char('sha256', { length: 64 }).notNull(),
  etag: text('etag').notNull(),
});
