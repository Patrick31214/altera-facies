import { z } from 'zod';
import { defineJob } from './define';

/**
 * Build 3B · 3D faces. Payloads carry ids only (never images, measurements or names).
 */

/**
 * Runs one reconstruction on the face engine: submit (idempotent per reconstruction), follow its progress,
 * store the encrypted result files, record the usage in the spend ledger and notify the requester.
 * Costs money: the kill switch and limits are checked before it runs; a blocked run is never retried.
 */
export const face3dReconstructionRun = defineJob({
  name: 'face3d.reconstruction_run',
  queue: 'face3d',
  schema: z.object({ reconstructionId: z.uuid(), organizationId: z.uuid().nullable() }),
  idempotencyKey: (d) => d.reconstructionId,
  spend: { meter: 'face3d.reconstruction' },
  attempts: 4,
  backoffMs: 15_000,
  timeoutMs: 25 * 60_000,
  audit: 'all',
});

/** Pushes a verified licensed pack (anatomy, built-in head) to the face engine and records the result. */
export const face3dPackInstall = defineJob({
  name: 'face3d.pack_install',
  queue: 'face3d',
  schema: z.object({ packId: z.uuid(), requestedBy: z.uuid() }),
  idempotencyKey: (d) => `${d.packId}:install`,
  attempts: 3,
  backoffMs: 30_000,
  timeoutMs: 30 * 60_000,
  audit: 'all',
});

/**
 * Keeps the engine in step with the platform: re-installs the installed packs on an engine that lost them
 * (replaced container or volume) and closes reconstructions whose engine job disappeared.
 */
export const face3dEngineSync = defineJob({
  name: 'face3d.engine_sync',
  queue: 'face3d',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/10 * * * *' },
  attempts: 2,
  timeoutMs: 15 * 60_000,
});

/** Face AI analysis or Photo AI checks of a patient's photos on the face engine. Metered once per analysis. */
export const face3dAnalysisRun = defineJob({
  name: 'face3d.analysis_run',
  queue: 'face3d',
  schema: z.object({ analysisId: z.uuid(), organizationId: z.uuid() }),
  idempotencyKey: (d) => d.analysisId,
  spend: { meter: 'face_ai.analysis' },
  attempts: 4,
  backoffMs: 10_000,
  timeoutMs: 10 * 60_000,
  audit: 'all',
});

export const FACE3D_JOBS = [face3dReconstructionRun, face3dPackInstall, face3dEngineSync, face3dAnalysisRun];
