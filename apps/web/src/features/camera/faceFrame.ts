/**
 * One face-tracking result, written in place by the tracker into preallocated typed arrays (no per-frame
 * allocation on our side). Landmark x/y are normalized to the source image (0–1, y down, NOT mirrored); z is
 * MediaPipe's relative depth (same scale as x, smaller = closer to the camera).
 */

/** MediaPipe Face Landmarker blend-shape categories, in its output order (ARKit names plus `_neutral`). */
export const BLENDSHAPE_NAMES = [
  '_neutral',
  'browDownLeft',
  'browDownRight',
  'browInnerUp',
  'browOuterUpLeft',
  'browOuterUpRight',
  'cheekPuff',
  'cheekSquintLeft',
  'cheekSquintRight',
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeLookDownLeft',
  'eyeLookDownRight',
  'eyeLookInLeft',
  'eyeLookInRight',
  'eyeLookOutLeft',
  'eyeLookOutRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeWideLeft',
  'eyeWideRight',
  'jawForward',
  'jawLeft',
  'jawOpen',
  'jawRight',
  'mouthClose',
  'mouthDimpleLeft',
  'mouthDimpleRight',
  'mouthFrownLeft',
  'mouthFrownRight',
  'mouthFunnel',
  'mouthLeft',
  'mouthLowerDownLeft',
  'mouthLowerDownRight',
  'mouthPressLeft',
  'mouthPressRight',
  'mouthPucker',
  'mouthRight',
  'mouthRollLower',
  'mouthRollUpper',
  'mouthShrugLower',
  'mouthShrugUpper',
  'mouthSmileLeft',
  'mouthSmileRight',
  'mouthStretchLeft',
  'mouthStretchRight',
  'mouthUpperUpLeft',
  'mouthUpperUpRight',
  'noseSneerLeft',
  'noseSneerRight',
] as const;
export type BlendshapeName = (typeof BLENDSHAPE_NAMES)[number];
export const BLENDSHAPE_COUNT = BLENDSHAPE_NAMES.length;

const INDEX = new Map<string, number>(BLENDSHAPE_NAMES.map((n, i) => [n, i]));
export function blendshapeIndex(name: string): number {
  return INDEX.get(name) ?? -1;
}

/** 468 mesh landmarks + 10 iris landmarks. */
export const MAX_LANDMARKS = 478;
export const MESH_LANDMARKS = 468;

export interface FaceFrame {
  hasFace: boolean;
  timestampMs: number;
  /** Size of the camera frame the landmarks refer to (px). */
  imageWidth: number;
  imageHeight: number;
  landmarkCount: number;
  /** x, y, z per landmark. */
  readonly landmarks: Float32Array;
  hasBlendshapes: boolean;
  /** In BLENDSHAPE_NAMES order, 0–1. */
  readonly blendshapes: Float32Array;
  hasMatrix: boolean;
  /** Facial transformation matrix (canonical face → camera space, cm), column-major. */
  readonly matrix: Float32Array;
}

export function createFaceFrame(): FaceFrame {
  return {
    hasFace: false,
    timestampMs: 0,
    imageWidth: 0,
    imageHeight: 0,
    landmarkCount: 0,
    landmarks: new Float32Array(MAX_LANDMARKS * 3),
    hasBlendshapes: false,
    blendshapes: new Float32Array(BLENDSHAPE_COUNT),
    hasMatrix: false,
    matrix: new Float32Array(16),
  };
}

/** Name → value view of a frame's blend shapes (for the documented, name-based formulas and tests). */
export function blendshapeRecord(values: ArrayLike<number>): Record<string, number> {
  const out: Record<string, number> = {};
  BLENDSHAPE_NAMES.forEach((name, i) => {
    out[name] = values[i] ?? 0;
  });
  return out;
}

/** Landmark i in image pixels. */
export function landmarkPx(frame: FaceFrame, i: number): [number, number] {
  return [
    (frame.landmarks[i * 3] ?? 0) * frame.imageWidth,
    (frame.landmarks[i * 3 + 1] ?? 0) * frame.imageHeight,
  ];
}
