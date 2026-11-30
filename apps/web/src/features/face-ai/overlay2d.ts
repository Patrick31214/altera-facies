/**
 * Face AI · 2D overlays on a standardized front photo (screen 3), from the 478 MediaPipe landmarks the engine
 * returns with the photo analysis (pixels of the original photo). Pure geometry: lines of the facial thirds,
 * the midline, the brows, and the treatment zones of the illustrative simulations (soft ellipses scaled by the
 * inter-ocular distance, so they follow any face size and position).
 */

export type Point = readonly [number, number];

/** MediaPipe face-mesh indices (Apache-2.0 canonical topology). Subject's right = image left on a front photo. */
export const LM = {
  foreheadTop: 10,
  foreheadMid: 151,
  glabella: 9,
  noseBridge: 168,
  noseTip: 1,
  subnasale: 2,
  upperLipTop: 0,
  stomion: 13,
  lowerLipBottom: 17,
  chinUpper: 199,
  menton: 152,
  rightEyeOuter: 33,
  rightEyeInner: 133,
  leftEyeInner: 362,
  leftEyeOuter: 263,
  rightBrowApex: 105,
  leftBrowApex: 334,
  rightAlar: 98,
  leftAlar: 327,
  rightMouth: 61,
  leftMouth: 291,
  rightCheekbone: 101,
  leftCheekbone: 330,
  rightJaw: 172,
  leftJaw: 397,
  rightLowerLid: 23,
  leftLowerLid: 253,
} as const;

export const KEY_POINTS = [LM.rightEyeOuter, LM.rightEyeInner, LM.leftEyeInner, LM.leftEyeOuter, LM.rightAlar, LM.leftAlar, LM.rightMouth, LM.leftMouth] as const;

const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function pointOf(landmarks: readonly Point[], index: number): Point {
  const p = landmarks[index];
  if (!p) throw new RangeError(`landmark ${index} missing (expected 478 landmarks)`);
  return p;
}

/** Distance between the eye centres (iris centres 468/473 when present, else the canthi mid-points). */
export function interOcular(landmarks: readonly Point[]): number {
  if (landmarks.length >= 478) return dist(pointOf(landmarks, 468), pointOf(landmarks, 473));
  return dist(mid(pointOf(landmarks, LM.rightEyeOuter), pointOf(landmarks, LM.rightEyeInner)), mid(pointOf(landmarks, LM.leftEyeInner), pointOf(landmarks, LM.leftEyeOuter)));
}

/** Facial midline from the glabella to the menton, extended to the top of the forehead. */
export function midline(landmarks: readonly Point[]): readonly [Point, Point] {
  return [pointOf(landmarks, LM.foreheadTop), pointOf(landmarks, LM.menton)];
}

/**
 * The y of the four boundaries of the facial thirds (trichion, glabella, subnasale, menton). The trichion is the
 * engine's detected hairline when available, else the top forehead landmark.
 */
export function thirdsBoundaries(landmarks: readonly Point[], trichionY?: number | null): readonly [number, number, number, number] {
  return [trichionY ?? pointOf(landmarks, LM.foreheadTop)[1], pointOf(landmarks, LM.glabella)[1], pointOf(landmarks, LM.subnasale)[1], pointOf(landmarks, LM.menton)[1]];
}

export interface Ellipse {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  /** Degrees, clockwise in image space. */
  readonly rotate: number;
}

/** Zone of each face region (regions.json ids) for the illustrative simulations, in units of the inter-ocular distance. */
const ZONES: Record<string, { at: (l: readonly Point[]) => Point; rx: number; ry: number; rotate?: (l: readonly Point[]) => number }> = {
  forehead: { at: (l) => mid(pointOf(l, LM.foreheadTop), pointOf(l, LM.foreheadMid)), rx: 0.85, ry: 0.24 },
  glabella: { at: (l) => pointOf(l, LM.glabella), rx: 0.22, ry: 0.16 },
  brow_right: { at: (l) => pointOf(l, LM.rightBrowApex), rx: 0.22, ry: 0.1 },
  brow_left: { at: (l) => pointOf(l, LM.leftBrowApex), rx: 0.22, ry: 0.1 },
  periorbital_right: { at: (l) => outward(l, LM.rightEyeOuter, LM.rightEyeInner, 0.16), rx: 0.14, ry: 0.22 },
  periorbital_left: { at: (l) => outward(l, LM.leftEyeOuter, LM.leftEyeInner, 0.16), rx: 0.14, ry: 0.22 },
  cheek_right: { at: (l) => pointOf(l, LM.rightCheekbone), rx: 0.3, ry: 0.2, rotate: () => -18 },
  cheek_left: { at: (l) => pointOf(l, LM.leftCheekbone), rx: 0.3, ry: 0.2, rotate: () => 18 },
  tear_trough_right: { at: (l) => pointOf(l, LM.rightLowerLid), rx: 0.2, ry: 0.07, rotate: () => -10 },
  tear_trough_left: { at: (l) => pointOf(l, LM.leftLowerLid), rx: 0.2, ry: 0.07, rotate: () => 10 },
  upper_lip: { at: (l) => mid(pointOf(l, LM.upperLipTop), pointOf(l, LM.stomion)), rx: 0.36, ry: 0.07 },
  lower_lip: { at: (l) => mid(pointOf(l, LM.stomion), pointOf(l, LM.lowerLipBottom)), rx: 0.34, ry: 0.08 },
  chin: { at: (l) => mid(pointOf(l, LM.chinUpper), pointOf(l, LM.menton)), rx: 0.3, ry: 0.15 },
  jawline_right: { at: (l) => mid(pointOf(l, LM.rightJaw), pointOf(l, LM.menton)), rx: 0.36, ry: 0.09, rotate: (l) => angleDeg(pointOf(l, LM.rightJaw), pointOf(l, LM.menton)) },
  jawline_left: { at: (l) => mid(pointOf(l, LM.leftJaw), pointOf(l, LM.menton)), rx: 0.36, ry: 0.09, rotate: (l) => angleDeg(pointOf(l, LM.menton), pointOf(l, LM.leftJaw)) },
  nose: { at: (l) => pointOf(l, LM.noseTip), rx: 0.18, ry: 0.28 },
};

function outward(l: readonly Point[], outer: number, inner: number, k: number): Point {
  const o = pointOf(l, outer);
  const i = pointOf(l, inner);
  const len = dist(o, i) || 1;
  const iod = interOcular(l);
  return [o[0] + ((o[0] - i[0]) / len) * k * iod, o[1] + ((o[1] - i[1]) / len) * k * iod];
}

function angleDeg(a: Point, b: Point): number {
  return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
}

export const ZONE_REGIONS = Object.keys(ZONES);

/** The ellipse of a region on this face, or null for a region without a 2D zone (neck, scalp…). */
export function zoneFor(landmarks: readonly Point[], regionId: string): Ellipse | null {
  const z = ZONES[regionId === 'periorbital' ? 'periorbital_right' : regionId];
  if (!z || landmarks.length < 468) return null;
  const iod = interOcular(landmarks);
  const [cx, cy] = z.at(landmarks);
  return { cx, cy, rx: z.rx * iod, ry: z.ry * iod, rotate: z.rotate ? z.rotate(landmarks) : 0 };
}

/** Bounding box of the face (with margin) to crop thumbnails consistently. */
export function faceBox(landmarks: readonly Point[], margin = 0.18): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of landmarks.slice(0, 468)) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  return { x: minX - w * margin, y: minY - h * margin, width: w * (1 + 2 * margin), height: h * (1 + 2 * margin) };
}
