import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AfCore from '@af/core';
import {
  FACE3D_JOBS,
  face3dAnalysisRun,
  face3dEngineSync,
  face3dPackInstall,
  face3dReconstructionRun,
  type JobQueues,
} from '@af/jobs';
import type { WorkerEnv } from '../src/env';
import type { JobRuntime } from '../src/framework';

/**
 * Build 3B · the worker side of the 3D modules, with the core runners and the engine client replaced: what each
 * job hands to the core, how a reconstruction that keeps failing is closed on its last attempt (nobody waits
 * forever), the engine client built only when it is configured, and the producers' payloads.
 */
const core = vi.hoisted(() => ({
  runReconstruction: vi.fn(),
  failStalledReconstruction: vi.fn(),
  runPackInstall: vi.fn(),
  syncFace3dEngine: vi.fn(),
  runAnalysis: vi.fn(),
  engineOptions: [] as unknown[],
}));

vi.mock('@af/core', async (importOriginal) => {
  const actual = await importOriginal<typeof AfCore>();
  class FaceEngineClient {
    constructor(options: unknown) {
      core.engineOptions.push(options);
    }
  }
  return {
    ...actual,
    FaceEngineClient,
    runReconstruction: core.runReconstruction,
    failStalledReconstruction: core.failStalledReconstruction,
    runPackInstall: core.runPackInstall,
    syncFace3dEngine: core.syncFace3dEngine,
    runAnalysis: core.runAnalysis,
  };
});

const { RetryableRunError } = await import('@af/core');
const { analysisRunHandler, engineSyncHandler, packInstallHandler, reconstructionRunHandler } =
  await import('../src/handlers/face3d');
const { createFace3dServices, registerFace3dJobs } = await import('../src/face3d');

const services = { marker: 'services' } as never;
const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
const RECON = '0193a0de-0000-7000-8000-000000000001';
const ORG = '0193a0de-0000-7000-8000-0000000000aa';

/** The context BullMQ gives the handler on attempt `attemptsMade + 1` of `attempts`. */
const ctx = <D>(data: D, attemptsMade = 0, attempts: number | null = 4) => ({
  data,
  job: { attemptsMade, opts: attempts === null ? {} : { attempts } } as never,
  services,
  log: log as never,
  idempotencyKey: 'k',
});

beforeEach(() => {
  vi.clearAllMocks();
  core.engineOptions.length = 0;
});

describe('face3d.reconstruction_run', () => {
  const data = { reconstructionId: RECON, organizationId: ORG };

  it('runs the reconstruction with a 20-minute follow budget and returns its state', async () => {
    core.runReconstruction.mockResolvedValue({ state: 'succeeded' });
    await expect(reconstructionRunHandler(ctx(data))).resolves.toEqual({ state: 'succeeded' });
    expect(core.runReconstruction).toHaveBeenCalledWith(services, RECON, { budgetMs: 20 * 60_000 });
    expect(core.failStalledReconstruction).not.toHaveBeenCalled();
  });

  it('leaves the record open and rethrows while attempts remain (BullMQ retries and the run resumes)', async () => {
    const error = new RetryableRunError('submit: engine_unavailable');
    core.runReconstruction.mockRejectedValue(error);
    await expect(reconstructionRunHandler(ctx(data, 2, 4))).rejects.toBe(error);
    expect(core.failStalledReconstruction).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reconstructionId: RECON, last: false, retryable: true }),
      'reconstruction run interrupted',
    );
  });

  it('on the last attempt closes a run the engine never answered as engine_unavailable', async () => {
    const error = new RetryableRunError('status: engine_unavailable');
    core.runReconstruction.mockRejectedValue(error);
    await expect(reconstructionRunHandler(ctx(data, 3, 4))).rejects.toBe(error);
    expect(core.failStalledReconstruction).toHaveBeenCalledWith(services, RECON, 'engine_unavailable');
  });

  it('on the last attempt closes any other failure as processing_failed', async () => {
    core.runReconstruction.mockRejectedValue(new Error('storage write failed'));
    await expect(reconstructionRunHandler(ctx(data, 3, 4))).rejects.toThrow('storage write failed');
    expect(core.failStalledReconstruction).toHaveBeenCalledWith(services, RECON, 'processing_failed');
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'storage write failed', last: true, retryable: false }),
      'reconstruction run interrupted',
    );
  });

  it('treats a job without retries as its own last attempt, and logs what was thrown even if it is not an Error', async () => {
    core.runReconstruction.mockRejectedValue('boom');
    await expect(reconstructionRunHandler(ctx(data, 0, null))).rejects.toBe('boom');
    expect(core.failStalledReconstruction).toHaveBeenCalledWith(services, RECON, 'processing_failed');
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'boom', last: true }),
      'reconstruction run interrupted',
    );
  });

  it('still rethrows the run error when closing the record fails too', async () => {
    const error = new RetryableRunError('engine down');
    core.runReconstruction.mockRejectedValue(error);
    core.failStalledReconstruction.mockRejectedValue(new Error('db down'));
    await expect(reconstructionRunHandler(ctx(data, 3, 4))).rejects.toThrow('db down');
  });
});

describe('the other 3D jobs hand their payload to the core', () => {
  it('face3d.pack_install installs the pack for whoever asked', async () => {
    core.runPackInstall.mockResolvedValue({ state: 'installed' });
    const requestedBy = '0193a0de-0000-7000-8000-0000000000bb';
    await expect(packInstallHandler(ctx({ packId: RECON, requestedBy }))).resolves.toEqual({
      state: 'installed',
    });
    expect(core.runPackInstall).toHaveBeenCalledWith(services, RECON, requestedBy);
  });

  it('face3d.engine_sync syncs the engine', async () => {
    core.syncFace3dEngine.mockResolvedValue({ reinstalled: [], requeued: 0, reachable: true });
    await expect(engineSyncHandler(ctx({ runAt: 'scheduled' }))).resolves.toMatchObject({ reachable: true });
    expect(core.syncFace3dEngine).toHaveBeenCalledWith(services);
  });

  it('face3d.analysis_run runs the analysis, and its failures reach BullMQ', async () => {
    core.runAnalysis.mockResolvedValueOnce({ state: 'succeeded' });
    await expect(analysisRunHandler(ctx({ analysisId: RECON, organizationId: ORG }))).resolves.toEqual({
      state: 'succeeded',
    });
    expect(core.runAnalysis).toHaveBeenCalledWith(services, RECON);
    core.runAnalysis.mockRejectedValueOnce(new Error('engine timeout'));
    await expect(analysisRunHandler(ctx({ analysisId: RECON, organizationId: ORG }))).rejects.toThrow(
      'engine timeout',
    );
  });
});

describe('the worker’s 3D services', () => {
  const env = (extra: Partial<WorkerEnv> = {}) =>
    ({ FACE_ENGINE_TIMEOUT_MS: 30_000, FACE3D_URL_TTL_SECONDS: 600, ...extra }) as WorkerEnv;
  const queues = () => {
    const enqueued: { name: string; data: unknown }[] = [];
    const q = {
      enqueue: vi.fn((def: { name: string }, data: unknown) =>
        Promise.resolve(void enqueued.push({ name: def.name, data })),
      ),
    };
    return { q: q as unknown as JobQueues, enqueued };
  };

  it('has no engine until both its URL and its signing key are configured', () => {
    expect(createFace3dServices(env(), queues().q).engine).toBeNull();
    expect(
      createFace3dServices(env({ FACE_ENGINE_URL: 'https://engine.internal' }), queues().q).engine,
    ).toBeNull();
    expect(createFace3dServices(env({ FACE_ENGINE_HMAC_KEY: 'k'.repeat(32) }), queues().q).engine).toBeNull();
    expect(core.engineOptions).toEqual([]);
  });

  it('builds the engine client from the environment', () => {
    const s = createFace3dServices(
      env({
        FACE_ENGINE_URL: 'https://engine.internal',
        FACE_ENGINE_HMAC_KEY: 'k'.repeat(32),
        FACE_ENGINE_TIMEOUT_MS: 45_000,
        FACE3D_URL_TTL_SECONDS: 300,
      }),
      queues().q,
    );
    expect(s.engine).not.toBeNull();
    expect(core.engineOptions).toEqual([
      { baseUrl: 'https://engine.internal', hmacKey: 'k'.repeat(32), timeoutMs: 45_000 },
    ]);
    expect(s.urlTtlSeconds).toBe(300);
    // Storage, realtime and notifications stay the platform's.
    expect(s.storage).toBeUndefined();
    expect(s.events).toBeUndefined();
  });

  it('queues each producer’s job with exactly its payload', async () => {
    const { q, enqueued } = queues();
    const { jobs } = createFace3dServices(env(), q);
    await jobs.reconstructionRun({ reconstructionId: RECON, organizationId: ORG });
    await jobs.reconstructionRun({ reconstructionId: RECON, organizationId: null });
    await jobs.packInstall({ packId: RECON, requestedBy: ORG });
    await jobs.analysisRun({ analysisId: RECON, organizationId: ORG });
    expect(enqueued).toEqual([
      { name: 'face3d.reconstruction_run', data: { reconstructionId: RECON, organizationId: ORG } },
      { name: 'face3d.reconstruction_run', data: { reconstructionId: RECON, organizationId: null } },
      { name: 'face3d.pack_install', data: { packId: RECON, requestedBy: ORG } },
      { name: 'face3d.analysis_run', data: { analysisId: RECON, organizationId: ORG } },
    ]);
    // Every payload passes its job's own schema (the runtime refuses anything else).
    for (const e of enqueued)
      expect(FACE3D_JOBS.find((j) => j.name === e.name)!.schema.safeParse(e.data).success).toBe(true);
  });

  it('registers the four 3D jobs with their handlers; the paid ones go through the spend guard', () => {
    const registered = new Map<string, unknown>();
    const runtime = {
      register(def: { name: string }, handler: unknown) {
        registered.set(def.name, handler);
        return runtime;
      },
    };
    registerFace3dJobs(runtime as unknown as JobRuntime);
    expect([...registered.keys()].sort()).toEqual(FACE3D_JOBS.map((j) => j.name).sort());
    expect(registered.get(face3dReconstructionRun.name)).toBe(reconstructionRunHandler);
    expect(registered.get(face3dPackInstall.name)).toBe(packInstallHandler);
    expect(registered.get(face3dEngineSync.name)).toBe(engineSyncHandler);
    expect(registered.get(face3dAnalysisRun.name)).toBe(analysisRunHandler);
    // Law 15: 3D processing and the face analysis are metered and stoppable before any engine work.
    expect(face3dReconstructionRun.spend).toEqual({ meter: 'face3d.reconstruction' });
    expect(face3dAnalysisRun.spend).toEqual({ meter: 'face_ai.analysis' });
  });
});
