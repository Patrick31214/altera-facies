import { FaceEngineClient, faceEngineMissingFiles, type Face3dServices } from '@af/core';
import { face3dAnalysisRun, face3dPackInstall, face3dReconstructionRun, type JobQueues } from '@af/jobs';

/** Build 3B · face engine client, storage adapter, job producers and events for the API process. */
export interface Face3dEnv {
  readonly FACE_ENGINE_URL?: string;
  readonly FACE_ENGINE_HMAC_KEY?: string;
  readonly FACE_ENGINE_TIMEOUT_MS: number;
  readonly FACE3D_URL_TTL_SECONDS: number;
  // Build 6A
  readonly NODE_ENV?: string;
  readonly FACE_ENGINE_FLAME_MODEL_SHA256?: string | undefined;
}

export function createFace3dServices(env: Face3dEnv, queues: JobQueues): Face3dServices {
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
