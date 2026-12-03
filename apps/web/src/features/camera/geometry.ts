import type { FaceFrame } from './faceFrame';
import { FACE_OVAL, IRIS_LEFT, IRIS_RIGHT, LM } from './landmarks';

/** Average human iris diameter (horizontal visible iris), the scale reference for the distance estimate. */
export const IRIS_DIAMETER_MM = 11.7;

/**
 * Browsers do not expose the camera intrinsics, so the focal length comes from a typical diagonal field of view:
 * phone front cameras are about 75–85°, laptop webcams 65–78°. With 78° the estimate is within about ±15 %, which
 * is enough for the 25–45 cm guidance band.
 */
export const DEFAULT_DIAGONAL_FOV_DEG = 78;

export function focalLengthPx(
  width: number,
  height: number,
  diagonalFovDeg = DEFAULT_DIAGONAL_FOV_DEG,
): number {
  return Math.hypot(width, height) / 2 / Math.tan((diagonalFovDeg * Math.PI) / 360);
}

function px(lm: ArrayLike<number>, i: number, w: number, h: number): [number, number] {
  return [(lm[i * 3] ?? 0) * w, (lm[i * 3 + 1] ?? 0) * h];
}

/**
 * Iris diameter in pixels: the larger of the two contour diameters (the vertical one is not shortened by head
 * turns, the horizontal one is not cut by the eyelids).
 */
export function irisDiameterPx(lm: ArrayLike<number>, iris: readonly number[], w: number, h: number): number {
  const [, a, b, c, d] = iris;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return 0;
  const [ax, ay] = px(lm, a, w, h);
  const [bx, by] = px(lm, b, w, h);
  const [cx, cy] = px(lm, c, w, h);
  const [dx, dy] = px(lm, d, w, h);
  return Math.max(Math.hypot(ax - cx, ay - cy), Math.hypot(bx - dx, by - dy));
}

/** Camera-to-face distance in cm from the iris (pinhole model), or null without iris landmarks. */
export function distanceFromIrisCm(
  lm: ArrayLike<number>,
  landmarkCount: number,
  width: number,
  height: number,
  diagonalFovDeg = DEFAULT_DIAGONAL_FOV_DEG,
): number | null {
  if (landmarkCount < 478 || width <= 0 || height <= 0) return null;
  // The larger iris belongs to the eye facing the camera (less foreshortened).
  const d = Math.max(
    irisDiameterPx(lm, IRIS_LEFT, width, height),
    irisDiameterPx(lm, IRIS_RIGHT, width, height),
  );
  if (d < 2) return null;
  return (focalLengthPx(width, height, diagonalFovDeg) * IRIS_DIAMETER_MM) / d / 10;
}

export interface FaceBox {
  /** Normalized image coordinates (0–1), unmirrored. */
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Bounding box of the face outline. */
export function faceBox(frame: FaceFrame): FaceBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const i of FACE_OVAL) {
    const x = frame.landmarks[i * 3] ?? 0;
    const y = frame.landmarks[i * 3 + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** The on-screen guide oval, in normalized coordinates of the camera frame (centre and radii). */
export interface GuideOval {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

export interface FramingResult {
  /** Every outline landmark lies inside the oval. */
  readonly inside: boolean;
  /** Face height (forehead top to chin) over the oval height. */
  readonly fill: number;
}

/** Framing against the guide oval (in camera-frame pixels, so non-square frames are handled exactly). */
export function framing(frame: FaceFrame, oval: GuideOval): FramingResult {
  const w = frame.imageWidth || 1;
  const h = frame.imageHeight || 1;
  const rx = oval.rx * w;
  const ry = oval.ry * h;
  let inside = true;
  for (const i of FACE_OVAL) {
    const dx = ((frame.landmarks[i * 3] ?? 0) - oval.cx) * w;
    const dy = ((frame.landmarks[i * 3 + 1] ?? 0) - oval.cy) * h;
    if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) > 1) {
      inside = false;
      break;
    }
  }
  const top = (frame.landmarks[LM.foreheadTop * 3 + 1] ?? 0) * h;
  const chin = (frame.landmarks[LM.chin * 3 + 1] ?? 0) * h;
  const topX = (frame.landmarks[LM.foreheadTop * 3] ?? 0) * w;
  const chinX = (frame.landmarks[LM.chin * 3] ?? 0) * w;
  return { inside, fill: Math.hypot(chin - top, chinX - topX) / (2 * ry) };
}

/** Eye openness (lid gap over eye width) of the subject's left and right eyes. */
export function eyeOpenness(lm: ArrayLike<number>, w: number, h: number): { left: number; right: number } {
  const ratio = (upper: number, lower: number, outer: number, inner: number) => {
    const [ux, uy] = px(lm, upper, w, h);
    const [lx, ly] = px(lm, lower, w, h);
    const [ox, oy] = px(lm, outer, w, h);
    const [ix, iy] = px(lm, inner, w, h);
    const width = Math.hypot(ox - ix, oy - iy);
    return width > 0 ? Math.hypot(ux - lx, uy - ly) / width : 0;
  };
  return {
    left: ratio(LM.leftEyeUpper, LM.leftEyeLower, LM.leftEyeOuter, LM.leftEyeInner),
    right: ratio(LM.rightEyeUpper, LM.rightEyeLower, LM.rightEyeOuter, LM.rightEyeInner),
  };
}
