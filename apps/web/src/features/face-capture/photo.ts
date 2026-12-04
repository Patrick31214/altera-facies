import type { Delegate } from '../camera/landmarker';
import type { CheckId } from './checks';
import type { CaptureView } from './views';

/** JPEG quality of every stored photo (contracts: ≥ 0.92). */
export const JPEG_QUALITY = 0.95;

/** What the device measured when the photo was taken (stored with the photo; the server re-checks it). */
export interface DeviceChecks {
  readonly source: 'camera' | 'file';
  /** False when the photo could not be analysed (e.g. no face found in a chosen file, or tracking unavailable). */
  readonly evaluated: boolean;
  /** Not every check passed ("fora do padrão"): a manual override, or a chosen file that fails the checks. */
  readonly outOfStandard: boolean;
  readonly manualOverride: boolean;
  readonly yawDeg: number | null;
  readonly pitchDeg: number | null;
  readonly rollDeg: number | null;
  readonly distanceCm: number | null;
  readonly lightMean: number | null;
  readonly lightOk: boolean | null;
  readonly sharpness: number | null;
  /** Largest expression blend shape (neutral check), as in the scan manifest. */
  readonly maxExpressionCoefficient: number | null;
  readonly expressionOk: boolean | null;
  readonly checks: readonly { readonly id: CheckId; readonly ok: boolean }[];
  readonly delegate: Delegate | null;
}

export interface CapturedPhoto {
  readonly view: CaptureView;
  /** JPEG (quality 0.95), sRGB, upright, unmirrored. */
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  /** ISO 8601 UTC. */
  readonly takenAt: string;
  readonly deviceChecks: DeviceChecks;
}

export class PhotoError extends Error {
  constructor(readonly code: 'encode_failed' | 'decode_failed' | 'no_frame') {
    super(code);
    this.name = 'PhotoError';
  }
}

function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new PhotoError('encode_failed'))),
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
}

function srgbCanvas(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' });
  if (!ctx) throw new PhotoError('encode_failed');
  return { canvas, ctx };
}

/**
 * The current camera frame at the stream's full resolution, as the camera sees it (unmirrored; browsers already
 * deliver upright frames), encoded as an sRGB JPEG.
 */
export async function stillFromVideo(
  video: HTMLVideoElement,
): Promise<{ blob: Blob; width: number; height: number }> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (width === 0 || height === 0) throw new PhotoError('no_frame');
  const { canvas, ctx } = srgbCanvas(width, height);
  ctx.drawImage(video, 0, 0, width, height);
  const blob = await toJpeg(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width, height };
}

/** Decodes a chosen file with its EXIF orientation applied (upright). The caller closes the bitmap. */
export async function decodeFile(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoError('decode_failed');
  }
}

/** Re-encodes an upright bitmap as an sRGB JPEG (any format the browser decodes: JPEG, PNG, WebP, HEIC on Safari). */
export async function jpegFromBitmap(
  bitmap: ImageBitmap,
): Promise<{ blob: Blob; width: number; height: number }> {
  const { canvas, ctx } = srgbCanvas(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, 0, 0);
  const blob = await toJpeg(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width: bitmap.width, height: bitmap.height };
}
