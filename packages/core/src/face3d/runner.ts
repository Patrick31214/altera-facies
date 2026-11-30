import { and, eq, isNull, sql } from 'drizzle-orm';
import { faceReconstructions, faceResultFiles, newId, withContext } from '@af/db';
import { auditDetached } from '../actions/executor';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { FaceEngineError, type EngineFile, type EngineJobView } from './engine-client';
import { face3dEvents } from './events';
import { PLATFORM_ENGINE_ORG, contentTypeOf, isEngineFileName, storageOf } from './views';

/**
 * Runs one reconstruction on the face engine (the worker's face3d.reconstruction_run job):
 *
 * 1. submit once per attempt key (the engine is idempotent on it), with the inputs read from storage;
 * 2. follow the engine job (≥ 1 s between polls), publishing progress, honouring a cancel request;
 * 3. on success, copy every output file (checksum-verified) into the platform's encrypted storage, keep the
 *    encrypted summary, record the usage in the spend ledger (idempotent) and notify the requester;
 * 4. on failure, keep the engine's error code and details (quality rejections list every photo's reasons).
 *
 * Safe to run again at any point (worker restart, retry): it resumes from what the database says.
 */
export const METER = 'face3d.reconstruction';
const MAX_RESUBMITS = 3;

export class RetryableRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableRunError';
  }
}

export interface RunOptions {
  /** Stop following after this many ms (the job retries and resumes); default 20 min. */
  readonly budgetMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

type Row = typeof faceReconstructions.$inferSelect;

async function load(services: Services, id: string): Promise<Row | null> {
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, id)).limit(1),
  );
  return rows[0] ?? null;
}

async function update(services: Services, id: string, set: Partial<typeof faceReconstructions.$inferInsert>): Promise<void> {
  await withContext(services.db, { scope: 'system' }, (tx) => tx.update(faceReconstructions).set(set).where(eq(faceReconstructions.id, id)));
}

const ACTIVE = new Set(['queued', 'submitted', 'running', 'storing']);

export async function runReconstruction(services: Services, reconstructionId: string, options: RunOptions = {}): Promise<{ state: string }> {
  const face3d = services.face3d;
  if (!face3d?.engine) throw new AppError('face_engine_not_configured');
  const engine = face3d.engine;
  const storage = storageOf(services);
  const events = face3dEvents(services);
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollMs = Math.max(1000, options.pollMs ?? 2000);
  const deadline = Date.now() + (options.budgetMs ?? 20 * 60_000);

  let row = await load(services, reconstructionId);
  if (!row || row.deletedAt) return { state: 'missing' };
  if (!ACTIVE.has(row.state)) return { state: row.state };
  const engineOrg = row.organizationId ?? PLATFORM_ENGINE_ORG;

  const progress = async (state: string, stage: string | null, fraction: number) => {
    await events.reconstructionProgress({
      reconstructionId,
      organizationId: row!.organizationId,
      clinicId: row!.clinicId,
      state,
      stage,
      progress: fraction,
    });
  };

  const finish = async (state: 'succeeded' | 'failed' | 'cancelled', errorCode: string | null) => {
    await events.reconstructionFinished({
      reconstructionId,
      organizationId: row!.organizationId,
      clinicId: row!.clinicId,
      requestedBy: row!.requestedBy,
      state,
      errorCode,
    });
    return { state };
  };

  // Cancel requested before the engine ever saw it.
  if (row.cancelRequestedAt && !row.engineJobId) {
    await update(services, reconstructionId, { state: 'cancelled', finishedAt: new Date(), stage: null });
    return finish('cancelled', null);
  }

  // 1. Submit.
  if (!row.engineJobId) {
    const files: Partial<Record<'front' | 'left' | 'right' | 'scan', EngineFile>> = {};
    for (const input of row.inputs) {
      const bytes = await storage.read(input.objectId);
      files[input.role] = {
        name: input.role === 'scan' ? 'scan.afscan' : `${input.role}.jpg`,
        contentType: input.role === 'scan' ? 'application/zip' : 'application/octet-stream',
        bytes,
      };
    }
    let job: EngineJobView;
    try {
      job = await engine.submit({ orgId: engineOrg, source: row.source, files, idempotencyKey: `${reconstructionId}:${row.attempts}` });
    } catch (error) {
      if (error instanceof FaceEngineError && error.retryable) throw new RetryableRunError(`submit: ${error.code}`);
      if (error instanceof FaceEngineError) {
        await update(services, reconstructionId, { state: 'failed', errorCode: error.code, errorDetails: error.details, finishedAt: new Date() });
        return finish('failed', error.code);
      }
      throw error;
    }
    await update(services, reconstructionId, {
      engineJobId: job.jobId,
      state: 'submitted',
      submittedAt: new Date(),
      stage: job.progress?.stage ?? 'queued',
      progress: job.progress?.fraction ?? 0,
      attempts: row.attempts + 1,
    });
    const reloaded = await load(services, reconstructionId);
    if (!reloaded) return { state: 'missing' };
    row = reloaded;
    await progress('submitted', row.stage, row.progress);
  }

  // 2. Follow.
  const jobId = row.engineJobId as string;
  let lastStage = row.stage;
  let lastFraction = row.progress;
  for (;;) {
    if (Date.now() > deadline) throw new RetryableRunError('still running at the engine; resuming later');
    const current = await load(services, reconstructionId);
    if (current?.cancelRequestedAt) {
      try {
        await engine.cancel(jobId, engineOrg);
      } catch (error) {
        if (!(error instanceof FaceEngineError) || error.status !== 409) throw error;
      }
    }
    let status: EngineJobView;
    try {
      status = await engine.status(jobId, engineOrg);
    } catch (error) {
      if (error instanceof FaceEngineError && error.status === 404) {
        // The engine lost the job (restart, new volume): resubmit under a new attempt key.
        return resubmit(services, row, 'engine_job_lost', options);
      }
      if (error instanceof FaceEngineError && error.retryable) throw new RetryableRunError(`status: ${error.code}`);
      throw error;
    }
    if (status.status === 'queued' || status.status === 'running') {
      const state = status.status === 'running' ? 'running' : 'submitted';
      if (status.progress.stage !== lastStage || Math.abs(status.progress.fraction - lastFraction) >= 0.02 || state !== current?.state) {
        lastStage = status.progress.stage;
        lastFraction = status.progress.fraction;
        await update(services, reconstructionId, {
          state,
          stage: lastStage,
          progress: lastFraction,
          ...(state === 'running' && !current?.startedAt ? { startedAt: status.startedAt ? new Date(status.startedAt) : new Date() } : {}),
        });
        await progress(state, lastStage, lastFraction);
      }
      await sleep(pollMs);
      continue;
    }
    const usage = status.usage ? { cpuSeconds: status.usage.cpuSeconds, wallSeconds: status.usage.wallSeconds } : {};
    if (status.status === 'cancelled') {
      await update(services, reconstructionId, { state: 'cancelled', finishedAt: new Date(), stage: null, ...usage });
      return finish('cancelled', null);
    }
    if (status.status === 'failed') {
      const code = status.error?.code ?? 'processing_failed';
      if ((code === 'engine_restarted' || code === 'timeout') && row.attempts < MAX_RESUBMITS) {
        return resubmit(services, row, code, options);
      }
      await update(services, reconstructionId, { state: 'failed', errorCode: code, errorDetails: status.error?.details ?? {}, finishedAt: new Date(), ...usage });
      return finish('failed', code);
    }
    if (status.resultExpired) return resubmit(services, row, 'result_expired', options);
    // 3. Store.
    await update(services, reconstructionId, { state: 'storing', stage: 'storing', progress: 0.98, ...usage });
    await progress('storing', 'storing', 0.98);
    try {
      await storeResult(services, row, jobId, engineOrg);
    } catch (error) {
      if (error instanceof FaceEngineError && error.code === 'result_expired') return resubmit(services, row, 'result_expired', options);
      if (error instanceof FaceEngineError && error.retryable) throw new RetryableRunError(`store: ${error.code}`);
      throw error;
    }
    return finish('succeeded', null);
  }
}

async function resubmit(services: Services, row: Row, reason: string, options: RunOptions): Promise<{ state: string }> {
  if (row.attempts >= MAX_RESUBMITS) {
    await update(services, row.id, { state: 'failed', errorCode: reason, finishedAt: new Date() });
    await face3dEvents(services).reconstructionFinished({
      reconstructionId: row.id,
      organizationId: row.organizationId,
      clinicId: row.clinicId,
      requestedBy: row.requestedBy,
      state: 'failed',
      errorCode: reason,
    });
    return { state: 'failed' };
  }
  await update(services, row.id, { engineJobId: null, state: 'queued', stage: reason, progress: 0 });
  return runReconstruction(services, row.id, options);
}

interface EngineSummary {
  fidelity?: 'precise' | 'estimated' | 'reference';
  accuracyMm?: number | null;
  anatomy?: { layers?: { id: string; status: string }[]; pack?: { sha256?: string } | null };
  builtin?: { sha256?: string } | null;
}

async function storeResult(services: Services, row: Row, jobId: string, engineOrg: string): Promise<void> {
  const face3d = services.face3d!;
  const engine = face3d.engine!;
  const storage = storageOf(services);
  const result = await engine.result(jobId, engineOrg);
  const existing = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ name: faceResultFiles.name, sha256: faceResultFiles.sha256 })
      .from(faceResultFiles)
      .where(and(eq(faceResultFiles.reconstructionId, row.id), isNull(faceResultFiles.deletedAt))),
  );
  const have = new Map(existing.map((f) => [f.name, f.sha256]));
  for (const entry of result.files) {
    if (!isEngineFileName(entry.name)) continue;
    if (have.get(entry.name) === entry.sha256) continue;
    const file = await engine.file(jobId, engineOrg, entry.name);
    if (file.sha256 !== entry.sha256) throw new FaceEngineError(502, 'engine_file_corrupt', `checksum mismatch for ${entry.name}`);
    const ref = await storage.put({
      organizationId: row.organizationId,
      purpose: 'face3d_result',
      name: `face3d/${row.id}/${entry.name}`,
      contentType: contentTypeOf(entry.name),
      bytes: file.bytes,
      sha256: file.sha256,
    });
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx.insert(faceResultFiles).values({
        id: newId(),
        organizationId: row.organizationId,
        reconstructionId: row.id,
        name: entry.name,
        contentType: contentTypeOf(entry.name),
        byteSize: file.bytes.byteLength,
        sha256: file.sha256,
        storageRef: ref,
      }),
    );
  }
  const summary = result.result as EngineSummary;
  const layerStatus = Object.fromEntries((summary.anatomy?.layers ?? []).map((l) => [l.id, l.status]));
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    const ledger = await services.spend.record(tx, {
      orgId: row.organizationId,
      clinicId: row.clinicId,
      meter: METER,
      quantity: 1,
      idempotencyKey: `${METER}:${row.id}`,
      sourceType: 'job',
      sourceId: row.id,
      actorUserId: row.requestedBy,
    });
    await tx
      .update(faceReconstructions)
      .set({
        state: 'succeeded',
        stage: null,
        progress: 1,
        finishedAt: new Date(),
        fidelity: summary.fidelity ?? null,
        accuracyMm: typeof summary.accuracyMm === 'number' ? summary.accuracyMm : null,
        layerStatus,
        anatomyPackSha256: summary.anatomy?.pack?.sha256 ?? null,
        builtinPackSha256: summary.builtin?.sha256 ?? null,
        summaryCt: services.crypto.encrypt(JSON.stringify(result.result), `face_reconstructions.summary_ct:${row.id}`),
        spendLedgerId: ledger.id || null,
        errorCode: null,
        errorDetails: null,
      })
      .where(eq(faceReconstructions.id, row.id));
  });
  await auditDetached(services, {
    action: 'face3d.reconstruction.succeeded',
    outcome: 'success',
    actorType: 'system',
    organizationId: row.organizationId,
    clinicId: row.clinicId,
    targetType: 'face_reconstruction',
    targetId: row.id,
    metadata: { files: result.files.length, source: row.source },
  });
}

/** Marks reconstructions whose run was dead-lettered (worker gave up) as failed, so nobody waits forever. */
export async function failStalledReconstruction(services: Services, reconstructionId: string, reason: string): Promise<void> {
  await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(faceReconstructions)
      .set({ state: 'failed', errorCode: reason, finishedAt: sql`now()` })
      .where(and(eq(faceReconstructions.id, reconstructionId), sql`state in ('queued','submitted','running','storing')`)),
  );
}
