import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { RetryableRunError, type Face3dServices } from '@af/core';
import { clinics, faceReconstructions, faceResultFiles, newId, organizations, withContext } from '@af/db';
import { cloneTestDatabase } from '@af/db/test-clone';
import {
  face3dFakes,
  insertPatientWithFaceConsent,
  type Face3dFakes,
} from '../../../packages/core/test/face3d-fakes';
import { loadWorkerEnv } from '../src/env';
import { reconstructionRunHandler } from '../src/handlers/face3d';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime';
import { testPlatformEnv } from './platform-env';

/**
 * Build 3B · `face3d.reconstruction_run` through the real worker runtime and PostgreSQL 17, with the face engine
 * replaced by the in-memory engine behind the real signed client: a run that finishes, one the engine refuses, and
 * one the engine never answers (left open for the retry, closed on the last attempt).
 */
const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const log = pino({ level: 'silent' });
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
let rt: WorkerRuntime;
let f: Face3dFakes;
const orgId = newId();
const clinicId = newId();

beforeAll(async () => {
  const { appUrl } = await cloneTestDatabase('workerface3d');
  const env = loadWorkerEnv({
    NODE_ENV: 'test',
    DATABASE_URL: appUrl,
    REDIS_URL: inject('redisUrl'),
    ENCRYPTION_KEKS: `test:${key(7)}`,
    ENCRYPTION_ACTIVE_KEK: 'test',
    BLIND_INDEX_KEY: key(9),
    SECRET_KEY: key(3),
    WORKER_CONCURRENCY: '1',
    ...testPlatformEnv(),
  });
  rt = await createWorkerRuntime(env, log, { prefix: `f${Date.now()}` });
  // No engine configured in this environment: the worker builds none.
  expect(rt.services.face3d?.engine).toBeNull();
  f = face3dFakes();
  (rt.services as { face3d?: Face3dServices }).face3d = f.services;
  f.engine.pollsUntilDone = 1;
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.insert(organizations).values({ id: orgId, name: 'Worker 3D', slug: `w3d-${orgId.slice(-6)}` });
    await tx
      .insert(clinics)
      .values({ id: clinicId, organizationId: orgId, name: 'Unidade', slug: 'unidade' });
  });
});
afterAll(() => rt.close());

async function reconstruction(): Promise<string> {
  const bytes = new Uint8Array([7, 8, 9]);
  const ref = await f.storage.put({
    organizationId: orgId,
    purpose: 'face3d_result',
    name: 'in/front.jpg',
    contentType: 'image/jpeg',
    bytes,
    sha256: sha(bytes),
  });
  const id = newId();
  const { patientId, consentId } = await insertPatientWithFaceConsent(rt.services.db, orgId);
  await withContext(rt.services.db, { scope: 'system' }, (tx) =>
    tx.insert(faceReconstructions).values({
      id,
      organizationId: orgId,
      clinicId,
      patientId,
      consentId,
      source: 'patient_photos',
      inputs: [{ role: 'front', objectId: ref, sha256: sha(bytes), byteSize: 3 }],
    }),
  );
  return id;
}

const row = async (id: string) =>
  (
    await withContext(rt.services.db, { scope: 'system' }, (tx) =>
      tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, id)),
    )
  )[0]!;

/** The handler as the runtime calls it on attempt `attemptsMade + 1` of the job's 4. */
const run = (reconstructionId: string, attemptsMade = 0) =>
  reconstructionRunHandler({
    data: { reconstructionId, organizationId: orgId },
    job: { attemptsMade, opts: { attempts: 4 } } as never,
    services: rt.services,
    log,
    idempotencyKey: reconstructionId,
  });

describe('face3d.reconstruction_run in the worker', () => {
  it('submits, follows and stores a finished reconstruction', async () => {
    const id = await reconstruction();
    await expect(run(id)).resolves.toEqual({ state: 'succeeded' });
    const r = await row(id);
    expect(r).toMatchObject({ state: 'succeeded', errorCode: null, attempts: 1, progress: 1 });
    expect(r.engineJobId).toBeTruthy();
    const files = await withContext(rt.services.db, { scope: 'system' }, (tx) =>
      tx
        .select({ name: faceResultFiles.name })
        .from(faceResultFiles)
        .where(eq(faceResultFiles.reconstructionId, id)),
    );
    expect(files.map((x) => x.name)).toEqual(
      expect.arrayContaining(['head.glb', 'measurements.json', 'regions.json']),
    );
    expect(f.events).toContainEqual({
      kind: 'finished',
      payload: expect.objectContaining({ reconstructionId: id, state: 'succeeded' }),
    });
    // The inputs went to the engine (the fake engine refuses any request without a valid contract signature).
    expect(f.engine.requests.some((q) => q.method === 'POST')).toBe(true);
    // A repeated delivery of the same job changes nothing.
    await expect(run(id)).resolves.toEqual({ state: 'succeeded' });
  });

  it('records the engine’s refusal as a finished failure, without retrying', async () => {
    const id = await reconstruction();
    f.engine.failNext = { code: 'quality_rejected', details: { reason: 'blur' } };
    try {
      await expect(run(id)).resolves.toEqual({ state: 'failed' });
    } finally {
      f.engine.failNext = null;
    }
    expect(await row(id)).toMatchObject({ state: 'failed', errorCode: 'quality_rejected' });
  });

  it('leaves a run the engine does not answer open for the retry, and closes it on the last attempt', async () => {
    const id = await reconstruction();
    f.engine.down = true;
    try {
      await expect(run(id, 0)).rejects.toBeInstanceOf(RetryableRunError);
      expect((await row(id)).state).toBe('queued');
      await expect(run(id, 2)).rejects.toBeInstanceOf(RetryableRunError);
      expect((await row(id)).state).toBe('queued');
      await expect(run(id, 3)).rejects.toBeInstanceOf(RetryableRunError);
    } finally {
      f.engine.down = false;
    }
    const r = await row(id);
    expect(r).toMatchObject({ state: 'failed', errorCode: 'engine_unavailable' });
    expect(r.finishedAt).toBeInstanceOf(Date);
    // Closed for good: a late retry does not reopen it.
    await expect(run(id)).resolves.toEqual({ state: 'failed' });
  });
});
