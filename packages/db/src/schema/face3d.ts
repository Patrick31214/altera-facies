import { bigint, boolean, integer, jsonb, numeric, pgTable, real, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

/** Build 3B · 3D faces (migration 0300). */

export type FaceSource = 'patient_scan' | 'patient_photos' | 'model_female' | 'model_male';
export type FaceFidelity = 'precise' | 'estimated' | 'reference';
export type ReconstructionState = 'queued' | 'submitted' | 'running' | 'storing' | 'succeeded' | 'failed' | 'cancelled';
export type ReconstructionInput = { role: 'front' | 'left' | 'right' | 'scan'; objectId: string; sha256: string; byteSize: number };

export const faceReconstructions = pgTable('face_reconstructions', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  source: text('source').$type<FaceSource>().notNull(),
  fidelity: text('fidelity').$type<FaceFidelity>(),
  state: text('state').$type<ReconstructionState>().notNull().default('queued'),
  stage: text('stage'),
  progress: real('progress').notNull().default(0),
  engineJobId: text('engine_job_id'),
  attempts: integer('attempts').notNull().default(0),
  requestedBy: uuid('requested_by'),
  inputs: jsonb('inputs').$type<ReconstructionInput[]>().notNull().default([]),
  errorCode: text('error_code'),
  errorDetails: jsonb('error_details').$type<Record<string, unknown>>(),
  cpuSeconds: numeric('cpu_seconds', { mode: 'number' }),
  wallSeconds: numeric('wall_seconds', { mode: 'number' }),
  accuracyMm: numeric('accuracy_mm', { mode: 'number' }),
  summaryCt: text('summary_ct'),
  layerStatus: jsonb('layer_status').$type<Record<string, string>>().notNull().default({}),
  anatomyPackSha256: text('anatomy_pack_sha256'),
  builtinPackSha256: text('builtin_pack_sha256'),
  spendLedgerId: uuid('spend_ledger_id'),
  submittedAt: tstz('submitted_at'),
  startedAt: tstz('started_at'),
  finishedAt: tstz('finished_at'),
  cancelRequestedAt: tstz('cancel_requested_at'),
  cancelRequestedBy: uuid('cancel_requested_by'),
});

export const faceResultFiles = pgTable('face_result_files', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  reconstructionId: uuid('reconstruction_id').notNull(),
  name: text('name').notNull(),
  contentType: text('content_type').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  storageRef: text('storage_ref').notNull(),
});

export type FacePackKind = 'anatomy' | 'builtin_head' | 'ar_layer';
export type FacePackStatus = 'uploading' | 'uploaded' | 'verifying' | 'verified' | 'rejected' | 'installing' | 'installed' | 'failed' | 'retired';

export const facePacks = pgTable('face_packs', {
  ...standardColumns(),
  kind: text('kind').$type<FacePackKind>().notNull(),
  target: text('target').notNull(),
  packKey: text('pack_key'),
  packVersion: text('pack_version'),
  vendor: text('vendor'),
  licence: jsonb('licence').$type<Record<string, unknown>>().notNull().default({}),
  commercialUse: boolean('commercial_use').notNull().default(false),
  sha256: text('sha256'),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  storageRef: text('storage_ref'),
  fileName: text('file_name'),
  verification: jsonb('verification').$type<Record<string, unknown>>(),
  status: text('status').$type<FacePackStatus>().notNull().default('uploaded'),
  errorCode: text('error_code'),
  derivedFrom: uuid('derived_from'),
  verifiedAt: tstz('verified_at'),
  installedAt: tstz('installed_at'),
  installedBy: uuid('installed_by'),
  retiredAt: tstz('retired_at'),
  retiredBy: uuid('retired_by'),
  // 0301 · resumable upload
  uploadPartSize: integer('upload_part_size'),
  uploadPartCount: integer('upload_part_count'),
  uploadParts: jsonb('upload_parts').$type<{ partNumber: number; sha256: string; byteSize: number }[]>().notNull().default([]),
  stagingPrefix: text('staging_prefix'),
  uploadExpiresAt: tstz('upload_expires_at'),
});
