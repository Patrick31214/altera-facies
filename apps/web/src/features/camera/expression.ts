import { BLENDSHAPE_NAMES, blendshapeIndex } from './faceFrame';

/**
 * Neutral-expression check from blend shapes, identical to the iOS scan (`ExpressionCheck` in
 * apps/ios/Packages/FaceScan/.../ScanGuidance.swift): gaze and blinks are ignored, every other coefficient must
 * stay below 0.2, and both eyes must be open (blink below 0.45). MediaPipe's `_neutral` score is not an
 * expression coefficient and is ignored too.
 */
export const NEUTRAL_IGNORED: ReadonlySet<string> = new Set([
  '_neutral',
  'eyeLookDownLeft',
  'eyeLookDownRight',
  'eyeLookInLeft',
  'eyeLookInRight',
  'eyeLookOutLeft',
  'eyeLookOutRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeBlinkLeft',
  'eyeBlinkRight',
]);
export const NEUTRAL_THRESHOLD = 0.2;
export const BLINK_THRESHOLD = 0.45;

const COUNTED = BLENDSHAPE_NAMES.map((n, i) => (NEUTRAL_IGNORED.has(n) ? -1 : i)).filter((i) => i >= 0);
const BLINK_LEFT = blendshapeIndex('eyeBlinkLeft');
const BLINK_RIGHT = blendshapeIndex('eyeBlinkRight');

/** The largest expression coefficient (what the scan manifest records as `maxBlendShape`). */
export function maxExpressionCoefficient(shapes: ArrayLike<number>): number {
  let max = 0;
  for (const i of COUNTED) max = Math.max(max, shapes[i] ?? 0);
  return max;
}

export function isNeutral(shapes: ArrayLike<number>): boolean {
  return maxExpressionCoefficient(shapes) < NEUTRAL_THRESHOLD;
}

export function eyesOpen(shapes: ArrayLike<number>): boolean {
  return (shapes[BLINK_LEFT] ?? 0) < BLINK_THRESHOLD && (shapes[BLINK_RIGHT] ?? 0) < BLINK_THRESHOLD;
}
