import { FaceEngineClient, faceEngineMissingFiles, type Face3dServices } from '@af/core';
import { face3dAnalysisRun, face3dEngineSync, face3dPackInstall, face3dReconstructionRun, type JobQueues } from '@af/jobs';
import type { WorkerEnv } from './env';
import type { JobRuntime } from './framework';
import { analysisRunHandler, engineSyncHandler, packInstallHandler, reconstructionRunHandler } from './handlers/face3d';

/** Build 3B · the worker side of the 3D modules: engine client, storage adapter, producers, events and jobs. */
export function createFace3dServices(env: WorkerEnv, queues: JobQueues): Face3dServices {
  // Build 6A · the engine is not started until its licensed file is installed: say what is missing instead.
  const missing = faceEngineMissingFiles(env);
  const engine =
    !missing.length && env.FACE_ENGINE_URL && env.FACE_ENGINE_HMAC_KEY
      ? new FaceEngineClient({ baseUrl: env.FACE_ENGINE_URL, hmacKey: env.FACE_ENGINE_HMAC_KEY, timeoutMs: env.FACE_ENGINE_TIMEOUT_MS })
      : null;
  return {
    engine,
    ...(missing.length ? { missing } : {}),
    // Storage, realtime and notifications: the platform's (Build 2), resolved from the services.
    urlTtlSeconds: env.FACE3D_URL_TTL_SECONDS,
    jobs: {
      reconstructionRun: async (i) => void (await queues.enqueue(face3dReconstructionRun, { reconstructionId: i.reconstructionId, organizationId: i.organizationId })),
      packInstall: async (i) => void (await queues.enqueue(face3dPackInstall, { packId: i.packId, requestedBy: i.requestedBy })),
      analysisRun: async (i) => void (await queues.enqueue(face3dAnalysisRun, { analysisId: i.analysisId, organizationId: i.organizationId })),
    },
  };
}

export function registerFace3dJobs(jobs: JobRuntime): void {
  jobs.register(face3dReconstructionRun, reconstructionRunHandler).register(face3dPackInstall, packInstallHandler).register(face3dEngineSync, engineSyncHandler).register(face3dAnalysisRun, analysisRunHandler);
}
