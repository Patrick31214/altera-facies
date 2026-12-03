/**
 * Level-of-detail choice by projected size (MSFT_lod + MSFT_screencoverage of the head file). Pure, no three.js.
 */

/** Fraction of the viewport height covered by a bounding sphere seen at `distance` (perspective, vertical fov). */
export function screenCoverage(radius: number, distance: number, fovDeg: number): number {
  if (distance <= radius) return Infinity;
  const half = Math.asin(radius / distance);
  return Math.tan(half) / Math.tan((fovDeg * Math.PI) / 360);
}

/**
 * Level for a coverage: the first level whose threshold the coverage reaches. `thresholds[i]` is the minimum
 * coverage of level i (the engine writes [0.5, 0.2, 0]); missing or malformed thresholds fall back to LOD0.
 */
export function chooseLod(coverage: number, thresholds: readonly number[] | null, levels: number): number {
  if (!thresholds || thresholds.length === 0 || levels <= 1) return 0;
  for (let i = 0; i < levels; i++) {
    const min = thresholds[i];
    if (min === undefined) return Math.max(0, i - 1);
    if (coverage >= min) return i;
  }
  return levels - 1;
}
