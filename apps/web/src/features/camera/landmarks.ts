/**
 * MediaPipe face-mesh landmark indices used by the camera features. "Left" and "right" are always the subject's
 * own sides (as in the face engine's `landmarks/canonical.py`); in an unmirrored camera image the subject's left
 * is on the image's right.
 */
export const LM = {
  foreheadTop: 10,
  chin: 152,
  noseTip: 1,
  rightEyeOuter: 33,
  rightEyeInner: 133,
  rightEyeUpper: 159,
  rightEyeLower: 145,
  leftEyeOuter: 263,
  leftEyeInner: 362,
  leftEyeUpper: 386,
  leftEyeLower: 374,
  rightCheekEdge: 234,
  leftCheekEdge: 454,
} as const;

/** Iris landmarks (refined model): centre first, then 4 contour points (opposite pairs: 1–3 and 2–4). */
export const IRIS_RIGHT = [468, 469, 470, 471, 472] as const;
export const IRIS_LEFT = [473, 474, 475, 476, 477] as const;

/** The face outline, clockwise from the top of the forehead. */
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
] as const;
