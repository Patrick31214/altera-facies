import { createFaceFrame } from '../camera/faceFrame';
import { SHARPNESS_FLOOR } from '../camera/imageMetrics';
import { loadFaceTracker, type FaceTracker } from '../camera/landmarker';
import { FaceQualitySampler } from '../camera/quality';
import { MUSCLE_COUNT } from '../ar-mirror/muscles';
import { evaluate } from './checks';
import { deviceChecksFrom, measureFrame } from './engine';
import { decodeFile, jpegFromBitmap, type CapturedPhoto } from './photo';
import { type ViewSpec } from './views';

let imageTracker: Promise<FaceTracker> | null = null;

/** One landmarker in IMAGE mode for chosen files, loaded on first use. */
function tracker(): Promise<FaceTracker> {
  imageTracker ??= loadFaceTracker('IMAGE');
  imageTracker.catch(() => {
    imageTracker = null;
  });
  return imageTracker;
}

/** Releases the IMAGE-mode landmarker (when the capture closes). */
export function releaseFileTracker(): void {
  const t = imageTracker;
  imageTracker = null;
  void t?.then((x) => x.close()).catch(() => undefined);
}

/**
 * The fallback when there is no camera: an existing photo becomes a standard JPEG (upright, sRGB) and is checked
 * on the device like a live photo (pose, expression, light, sharpness). The distance cannot be known from a file.
 * Photos that fail the checks are labelled "fora do padrão"; if tracking cannot run, the photo is kept unevaluated.
 */
export async function photoFromFile(file: Blob, view: ViewSpec): Promise<CapturedPhoto> {
  const bitmap = await decodeFile(file);
  try {
    const still = await jpegFromBitmap(bitmap);
    const takenAt = new Date().toISOString();
    let t: FaceTracker | null = null;
    try {
      t = await tracker();
    } catch {
      t = null;
    }
    if (!t) {
      return {
        view: view.id,
        ...still,
        takenAt,
        deviceChecks: deviceChecksFrom({
          source: 'file',
          measurements: null,
          evaluation: null,
          quality: null,
          pose: null,
          maxExpression: null,
          manualOverride: false,
          delegate: null,
        }),
      };
    }
    const frame = createFaceFrame();
    t.detect(bitmap, 0, frame, bitmap.width, bitmap.height);
    const quality = frame.hasFace ? new FaceQualitySampler().sample(bitmap, frame) : null;
    const q = quality ? { light: quality.lightVerdict, sharp: quality.sharpness >= SHARPNESS_FLOOR } : null;
    const r = measureFrame(frame, view, null, q, new Float32Array(MUSCLE_COUNT), false);
    const evaluation = evaluate(view, r.measurements);
    return {
      view: view.id,
      ...still,
      takenAt,
      deviceChecks: deviceChecksFrom({
        source: 'file',
        measurements: r.measurements,
        evaluation,
        quality,
        pose: r.pose,
        maxExpression: r.maxExpression,
        manualOverride: false,
        delegate: t.delegate,
      }),
    };
  } finally {
    bitmap.close();
  }
}
