import type { FaceEngineClient } from './engine-client';

/**
 * Build 3B · what the 3D modules need from the rest of the platform, injected by the API and the worker.
 * Object storage, realtime and notifications belong to the platform (Build 2); these ports adapt to them.
 */

/** Encrypted, private object storage (results of face reconstructions, licensed packs). */
export interface Face3dObjectStore {
  /** Stores the bytes encrypted at rest and returns the platform's storage reference. */
  put(input: {
    readonly organizationId: string | null;
    readonly purpose: 'face3d_result' | 'face3d_pack';
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
    readonly sha256: string;
  }): Promise<string>;
  read(ref: string): Promise<Uint8Array>;
  /** A short-lived signed download URL. */
  signedUrl(ref: string, opts: { readonly ttlSeconds: number; readonly contentType: string; readonly downloadName?: string }): Promise<{ url: string; expiresAt: Date }>;
}

/** Progress and completion events (realtime to the open screens, notifications to the requester). */
export interface Face3dEvents {
  reconstructionProgress(event: {
    readonly reconstructionId: string;
    readonly organizationId: string | null;
    readonly clinicId: string | null;
    readonly state: string;
    readonly stage: string | null;
    readonly progress: number;
  }): Promise<void>;
  reconstructionFinished(event: {
    readonly reconstructionId: string;
    readonly organizationId: string | null;
    readonly clinicId: string | null;
    readonly requestedBy: string | null;
    readonly state: 'succeeded' | 'failed' | 'cancelled';
    readonly errorCode: string | null;
  }): Promise<void>;
}

export interface Face3dJobs {
  reconstructionRun(input: { readonly reconstructionId: string; readonly organizationId: string | null }): Promise<void>;
  packInstall(input: { readonly packId: string; readonly requestedBy: string }): Promise<void>;
  analysisRun(input: { readonly analysisId: string; readonly organizationId: string }): Promise<void>;
}

export interface Face3dServices {
  /** null when FACE_ENGINE_URL / FACE_ENGINE_HMAC_KEY are not configured (actions answer face_engine_not_configured). */
  readonly engine: FaceEngineClient | null;
  /** Build 6A · files the engine waits for (engine null, not started); actions answer face_engine_model_missing. */
  readonly missing?: readonly string[];
  /** Defaults to the platform's object storage (PlatformObjectStore); null = unavailable (face_storage_unavailable). */
  readonly storage?: Face3dObjectStore | null;
  readonly jobs: Face3dJobs;
  /** Defaults to the platform's realtime channels and notifications (face3d/events.ts). */
  readonly events?: Face3dEvents;
  /** Signed URL lifetime for result files. */
  readonly urlTtlSeconds: number;
}

/** No-op events (tests, and processes that do not publish). */
export const silentFace3dEvents: Face3dEvents = {
  reconstructionProgress: () => Promise.resolve(),
  reconstructionFinished: () => Promise.resolve(),
};
