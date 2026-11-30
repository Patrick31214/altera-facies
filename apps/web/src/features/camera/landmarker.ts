import type { FaceLandmarker, FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import { blendshapeIndex, type FaceFrame, MAX_LANDMARKS } from './faceFrame';
import { FACE_LANDMARKER_SHA256, vendorUrl } from './mediapipeAssets';

/**
 * MediaPipe Face Landmarker, loaded lazily (its ~45 KB gzipped bundle, the 14 MB WebAssembly and the 3.7 MB model
 * are fetched only when a camera feature starts) from our own origin. GPU delegate first, CPU when the GPU path is
 * unavailable. Everything runs on the device: no frame, landmark or blend shape leaves the browser.
 */
export type RunningMode = 'VIDEO' | 'IMAGE';
export type Delegate = 'GPU' | 'CPU';

export interface FaceTracker {
  readonly delegate: Delegate;
  readonly mode: RunningMode;
  /** Detects into `out` (VIDEO mode: timestamps must increase). Returns whether a face was found. */
  detect(
    source: TexImageSource,
    timestampMs: number,
    out: FaceFrame,
    imageWidth: number,
    imageHeight: number,
  ): boolean;
  close(): void;
}

export class ModelIntegrityError extends Error {
  constructor() {
    super('face landmarker model failed its SHA-256 check');
    this.name = 'ModelIntegrityError';
  }
}

export function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

let modelPromise: Promise<Uint8Array> | null = null;

/** Fetches and verifies the model once per page (the browser HTTP cache keeps it across visits). */
function loadModel(): Promise<Uint8Array> {
  modelPromise ??= (async () => {
    const res = await fetch(vendorUrl('face_landmarker.task'), { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`face landmarker model: HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    const digest = toHex(await crypto.subtle.digest('SHA-256', buffer));
    if (digest !== FACE_LANDMARKER_SHA256) throw new ModelIntegrityError();
    return new Uint8Array(buffer);
  })();
  modelPromise.catch(() => {
    modelPromise = null;
  });
  return modelPromise;
}

type Landmarker = FaceLandmarker;
type Result = FaceLandmarkerResult;

/** Copies a MediaPipe result into the preallocated frame (category names → our fixed blend-shape order). */
function copyResult(result: Result, out: FaceFrame, timestampMs: number, w: number, h: number): boolean {
  out.timestampMs = timestampMs;
  out.imageWidth = w;
  out.imageHeight = h;
  const landmarks = result.faceLandmarks[0];
  if (!landmarks || landmarks.length === 0) {
    out.hasFace = false;
    out.hasBlendshapes = false;
    out.hasMatrix = false;
    out.landmarkCount = 0;
    return false;
  }
  const n = Math.min(landmarks.length, MAX_LANDMARKS);
  for (let i = 0; i < n; i++) {
    const p = landmarks[i];
    if (!p) continue;
    out.landmarks[i * 3] = p.x;
    out.landmarks[i * 3 + 1] = p.y;
    out.landmarks[i * 3 + 2] = p.z;
  }
  out.landmarkCount = n;
  out.hasFace = true;
  const categories = result.faceBlendshapes[0]?.categories;
  if (categories) {
    for (const c of categories) {
      const i = blendshapeIndex(c.categoryName);
      if (i >= 0) out.blendshapes[i] = c.score;
    }
    out.hasBlendshapes = true;
  } else {
    out.hasBlendshapes = false;
  }
  const matrix = result.facialTransformationMatrixes[0]?.data;
  if (matrix && matrix.length === 16) {
    for (let i = 0; i < 16; i++) out.matrix[i] = matrix[i] ?? 0;
    out.hasMatrix = true;
  } else {
    out.hasMatrix = false;
  }
  return true;
}

export async function loadFaceTracker(
  mode: RunningMode,
  options: { signal?: AbortSignal; preferGpu?: boolean } = {},
): Promise<FaceTracker> {
  const { signal, preferGpu = true } = options;
  const [vision, model] = await Promise.all([import('@mediapipe/tasks-vision'), loadModel()]);
  signal?.throwIfAborted();
  const fileset = {
    wasmLoaderPath: new URL(vendorUrl('vision_wasm_internal.js'), location.href).href,
    wasmBinaryPath: new URL(vendorUrl('vision_wasm_internal.wasm'), location.href).href,
  };
  const create = (delegate: Delegate) =>
    vision.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model.slice(), delegate },
      runningMode: mode,
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  let landmarker: Landmarker;
  let delegate: Delegate = preferGpu ? 'GPU' : 'CPU';
  try {
    landmarker = await create(delegate);
  } catch (error) {
    if (delegate === 'CPU') throw error;
    delegate = 'CPU';
    landmarker = await create('CPU');
  }
  if (signal?.aborted) {
    landmarker.close();
    signal.throwIfAborted();
  }
  let lastTs = -1;
  let closed = false;
  return {
    delegate,
    mode,
    detect(source, timestampMs, out, w, h) {
      if (closed) return false;
      if (mode === 'VIDEO') {
        // MediaPipe requires strictly increasing timestamps.
        const ts = timestampMs <= lastTs ? lastTs + 1 : timestampMs;
        lastTs = ts;
        return copyResult(landmarker.detectForVideo(source, ts), out, ts, w, h);
      }
      return copyResult(landmarker.detect(source), out, timestampMs, w, h);
    },
    close() {
      if (closed) return;
      closed = true;
      landmarker.close();
    },
  };
}
