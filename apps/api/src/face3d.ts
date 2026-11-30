import { FaceEngineClient, type Face3dObjectStore, type Face3dServices } from '@af/core';
import { face3dPackInstall, face3dReconstructionRun, type JobQueues } from '@af/jobs';

/** Build 3B · face engine client, storage adapter, job producers and events for the API process. */
export interface Face3dEnv {
  readonly FACE_ENGINE_URL?: string;
  readonly FACE_ENGINE_HMAC_KEY?: string;
  readonly FACE_ENGINE_TIMEOUT_MS: number;
  readonly FACE3D_URL_TTL_SECONDS: number;
}

export function createFace3dServices(env: Face3dEnv, queues: JobQueues, storage: Face3dObjectStore | null): Face3dServices {
  const engine =
    env.FACE_ENGINE_URL && env.FACE_ENGINE_HMAC_KEY
      ? new FaceEngineClient({ baseUrl: env.FACE_ENGINE_URL, hmacKey: env.FACE_ENGINE_HMAC_KEY, timeoutMs: env.FACE_ENGINE_TIMEOUT_MS })
      : null;
  return {
    engine,
    storage,
    urlTtlSeconds: env.FACE3D_URL_TTL_SECONDS,
    jobs: {
      reconstructionRun: async (i) => void (await queues.enqueue(face3dReconstructionRun, { reconstructionId: i.reconstructionId, organizationId: i.organizationId })),
      packInstall: async (i) => void (await queues.enqueue(face3dPackInstall, { packId: i.packId, requestedBy: i.requestedBy })),
    },
    events: {
      reconstructionProgress: () => Promise.resolve(),
      reconstructionFinished: () => Promise.resolve(),
    },
  };
}
