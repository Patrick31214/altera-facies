import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clinics, facePacks, faceReconstructions, newId, organizations, withContext } from '@af/db';
import { failStalledReconstruction, RetryableRunError, runReconstruction, syncFace3dEngine, type Face3dServices } from '../src/index';
import { face3dFakes, insertPatientWithFaceConsent, type Face3dFakes } from './face3d-fakes';
import { createHarness, type Harness } from './harness';

/** Build 3B · the reconstruction runner and the engine sync through every failure path (PostgreSQL 17). */
let h: Harness;
let f: Face3dFakes;
const orgId = newId();
const clinicId = newId();
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const fast = { sleep: () => Promise.resolve(), pollMs: 1000 };

async function recon(extra: Partial<typeof faceReconstructions.$inferInsert> = {}): Promise<string> {
  const bytes = new Uint8Array([4, 5, 6]);
  const ref = await f.storage.put({ organizationId: orgId, purpose: 'face3d_result', name: 'in/front.jpg', contentType: 'image/jpeg', bytes, sha256: sha(bytes) });
  const id = newId();
  const { patientId, consentId } = await insertPatientWithFaceConsent(h.services.db, orgId);
  await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.insert(faceReconstructions).values({ id, organizationId: orgId, clinicId, patientId, consentId, source: 'patient_photos', inputs: [{ role: 'front', objectId: ref, sha256: sha(bytes), byteSize: 3 }], ...extra }),
  );
  return id;
}

const row = async (id: string) => (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, id))))[0]!;

beforeAll(async () => {
  h = await createHarness('face3d-runner');
  f = face3dFakes();
  (h.services as { face3d?: Face3dServices }).face3d = f.services;
  await withContext(h.services.db, { scope: 'system' }, async (tx) => {
    await tx.insert(organizations).values({ id: orgId, name: 'Runner', slug: `runner-${orgId.slice(-6)}` });
    await tx.insert(clinics).values({ id: clinicId, organizationId: orgId, name: 'Unit', slug: 'unit' });
  });
});
afterAll(() => h.close());

describe('reconstruction runner', () => {
  it('needs the engine and the storage configured', async () => {
    const services = { ...h.services, face3d: { ...f.services, engine: null } };
    await expect(runReconstruction(services, newId())).rejects.toMatchObject({ code: 'face_engine_not_configured' });
    await expect(runReconstruction({ ...h.services, face3d: { ...f.services, storage: null } }, newId())).rejects.toMatchObject({ code: 'face_storage_unavailable' });
    await expect(runReconstruction({ ...h.services, face3d: undefined }, newId())).rejects.toMatchObject({ code: 'face_engine_not_configured' });
  });

  it('ignores missing, deleted and finished records', async () => {
    await expect(runReconstruction(h.services, newId())).resolves.toEqual({ state: 'missing' });
    const deleted = await recon({ deletedAt: new Date(), deletionReason: 'teste' });
    await expect(runReconstruction(h.services, deleted)).resolves.toEqual({ state: 'missing' });
    const done = await recon({ state: 'failed' });
    await expect(runReconstruction(h.services, done)).resolves.toEqual({ state: 'failed' });
  });

  it('stops at the engine when a cancel is requested while it runs', async () => {
    const id = await recon();
    f.engine.pollsUntilDone = 99;
    let polls = 0;
    const run = runReconstruction(h.services, id, {
      pollMs: 1000,
      sleep: async () => {
        polls++;
        if (polls === 1) await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(faceReconstructions).set({ cancelRequestedAt: new Date() }).where(eq(faceReconstructions.id, id)));
      },
    });
    await expect(run).resolves.toEqual({ state: 'cancelled' });
    f.engine.pollsUntilDone = 2;
    expect((await row(id)).state).toBe('cancelled');
    expect(f.engine.requests.some((r) => r.path.endsWith('/cancel'))).toBe(true);
  });

  it('resubmits when the engine lost the job or restarted, under a new attempt key', async () => {
    const id = await recon();
    f.engine.pollsUntilDone = 99;
    let once = true;
    const out = await runReconstruction(h.services, id, {
      pollMs: 1000,
      sleep: () => {
        if (once) {
          once = false;
          f.engine.jobs.clear(); // the engine's volume was replaced
          f.engine.pollsUntilDone = 1;
        }
        return Promise.resolve();
      },
    });
    expect(out).toEqual({ state: 'succeeded' });
    expect((await row(id)).attempts).toBe(2);
    f.engine.pollsUntilDone = 2;

    const restarted = await recon();
    f.engine.failNext = { code: 'engine_restarted', details: {} };
    const p = runReconstruction(h.services, restarted, {
      ...fast,
      sleep: () => {
        f.engine.failNext = null;
        return Promise.resolve();
      },
    });
    await expect(p).resolves.toEqual({ state: 'succeeded' });
  });

  it('gives up after three submissions', async () => {
    const id = await recon({ attempts: 3 });
    f.engine.failNext = { code: 'timeout', details: {} };
    await expect(runReconstruction(h.services, id, fast)).resolves.toEqual({ state: 'failed' });
    f.engine.failNext = null;
    expect((await row(id)).errorCode).toBe('timeout');
  });

  it('retries later when the engine is down or paused, and fails on a refused request', async () => {
    const down = await recon();
    f.engine.down = true;
    await expect(runReconstruction(h.services, down, fast)).rejects.toBeInstanceOf(RetryableRunError);
    f.engine.down = false;
    f.engine.submitError = { status: 503, code: 'engine_paused' };
    await expect(runReconstruction(h.services, down, fast)).rejects.toBeInstanceOf(RetryableRunError);
    await expect(runReconstruction(h.services, down, fast)).resolves.toEqual({ state: 'succeeded' });

    const refused = await recon();
    f.engine.submitError = { status: 400, code: 'invalid_request' };
    await expect(runReconstruction(h.services, refused, fast)).resolves.toEqual({ state: 'failed' });
    expect((await row(refused)).errorCode).toBe('invalid_request');
  });

  it('hands over to a later run when its time budget ends, and that run resumes the same job', async () => {
    const id = await recon();
    f.engine.pollsUntilDone = 3;
    await expect(runReconstruction(h.services, id, { ...fast, budgetMs: -1 })).rejects.toBeInstanceOf(RetryableRunError);
    const jobs = f.engine.jobs.size;
    await expect(runReconstruction(h.services, id, fast)).resolves.toEqual({ state: 'succeeded' });
    expect(f.engine.jobs.size).toBe(jobs);
    f.engine.pollsUntilDone = 2;
  });

  it('closes a run the worker gave up on, but never a finished one', async () => {
    const stuck = await recon({ state: 'running' });
    await failStalledReconstruction(h.services, stuck, 'engine_unavailable');
    expect(await row(stuck)).toMatchObject({ state: 'failed', errorCode: 'engine_unavailable' });
    const done = await recon({ state: 'succeeded' });
    await failStalledReconstruction(h.services, done, 'x');
    expect((await row(done)).state).toBe('succeeded');
  });
});

describe('engine sync', () => {
  it('re-installs packs an engine lost and re-enqueues forgotten reconstructions', async () => {
    const zip = new Uint8Array([1, 9, 9, 1]);
    const ref = await f.storage.put({ organizationId: null, purpose: 'face3d_pack', name: 'anatomy.zip', contentType: 'application/zip', bytes: zip, sha256: sha(zip) });
    const head = new Uint8Array([2, 8, 8, 2]);
    const headRef = await f.storage.put({ organizationId: null, purpose: 'face3d_pack', name: 'female.zip', contentType: 'application/zip', bytes: head, sha256: sha(head) });
    await withContext(h.services.db, { scope: 'system' }, async (tx) => {
      await tx.insert(facePacks).values({ id: newId(), kind: 'anatomy', target: 'anatomy', sha256: sha(zip), byteSize: 4, storageRef: ref, status: 'installed', commercialUse: true });
      await tx.insert(facePacks).values({ id: newId(), kind: 'builtin_head', target: 'model_female', sha256: sha(head), byteSize: 4, storageRef: headRef, status: 'installed', commercialUse: true });
    });
    const forgotten = await recon({ createdAt: new Date(Date.now() - 3_600_000) });
    const first = await syncFace3dEngine(h.services);
    expect(first.reinstalled.sort()).toEqual(['anatomy:anatomy', 'builtin_head:model_female']);
    expect(first.requeued).toBeGreaterThanOrEqual(1);
    expect(f.enqueued.some((e) => e.id === forgotten)).toBe(true);
    // In step now: nothing to do.
    expect((await syncFace3dEngine(h.services)).reinstalled).toEqual([]);
    f.engine.down = true;
    expect(await syncFace3dEngine(h.services)).toMatchObject({ reinstalled: [], requeued: 0, reachable: false });
    f.engine.down = false;
    expect(await syncFace3dEngine({ ...h.services, face3d: { ...f.services, storage: null } })).toMatchObject({ reachable: false });
  });
});
