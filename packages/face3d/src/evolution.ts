import {
  applyRigid,
  DEFAULT_ALIGNMENT_REGIONS,
  IDENTITY_TRANSFORM,
  rigidAlign,
  verticesInRegions,
  type RigidTransform,
} from './align';
import { triangleArea } from './mesh';
import { NO_REGION, type RegionMap } from './regions';
import type { ModelMesh } from './types';

/**
 * Beauty Evolution: how a head changed between two sessions, measured on the reference head.
 *
 * - Per vertex: the signed displacement along the reference normal, in mm (positive = more volume, outward).
 * - Per triangle: volume = area × mean displacement of its corners; one third of it (and of its area) goes to the
 *   region of each corner, so region volumes add up exactly to the total. 1 ml = 1000 mm³.
 * - Vertices missing from either head are NaN and every triangle touching them is left out. Regions with no
 *   valid vertex report null statistics instead of zeros, so a missing region is never shown as "no change".
 */

export interface RegionEvolution {
  readonly id: string;
  readonly index: number;
  /** Valid vertices in the region. */
  readonly vertexCount: number;
  /** Surface covered, cm² (on the reference head). */
  readonly areaCm2: number;
  readonly volumeMl: number;
  readonly meanMm: number | null;
  readonly minMm: number | null;
  readonly maxMm: number | null;
  /** The signed displacement of largest magnitude. */
  readonly peakMm: number | null;
}

export interface EvolutionResult {
  /** Signed displacement per model vertex, mm (NaN where unknown). */
  readonly displacementMm: Float32Array;
  readonly totalVolumeMl: number;
  readonly totalAreaCm2: number;
  readonly validVertexCount: number;
  /** One entry per region of the region map, in its order (empty without a region map). */
  readonly regions: readonly RegionEvolution[];
}

/** Signed displacement (mm) of `compared` (already aligned) along the reference normals. */
export function normalDisplacementMm(
  reference: ModelMesh,
  compared: Float32Array,
  out: Float32Array = new Float32Array(reference.vertexCount),
): Float32Array {
  if (compared.length !== reference.vertexCount * 3)
    throw new RangeError('compared head has another topology');
  const { positions, normals, present } = reference;
  for (let v = 0; v < reference.vertexCount; v++) {
    const i = v * 3;
    const nx = normals[i]!;
    const ny = normals[i + 1]!;
    const nz = normals[i + 2]!;
    const d =
      (compared[i]! - positions[i]!) * nx +
      (compared[i + 1]! - positions[i + 1]!) * ny +
      (compared[i + 2]! - positions[i + 2]!) * nz;
    out[v] = present[v] && nx * nx + ny * ny + nz * nz > 0.5 && Number.isFinite(d) ? d * 1000 : Number.NaN;
  }
  return out;
}

/** Volumes and statistics from a per-vertex displacement field on the reference head. */
export function evolutionFromDisplacement(
  reference: ModelMesh,
  displacementMm: Float32Array,
  regions: RegionMap | null = null,
): EvolutionResult {
  if (displacementMm.length !== reference.vertexCount) throw new RangeError('one displacement per vertex');
  if (regions && regions.vertexRegion.length !== reference.vertexCount) {
    throw new RangeError('the region map belongs to another topology');
  }
  const regionCount = regions ? regions.ids.length : 0;
  const volume = new Float64Array(regionCount);
  const area = new Float64Array(regionCount);
  let totalVolume = 0;
  let totalArea = 0;
  const tris = reference.triangles;
  for (let t = 0; t < tris.length / 3; t++) {
    const a = tris[t * 3]!;
    const b = tris[t * 3 + 1]!;
    const c = tris[t * 3 + 2]!;
    const mean = (displacementMm[a]! + displacementMm[b]! + displacementMm[c]!) / 3;
    const areaMm2 = triangleArea(reference.positions, tris, t) * 1e6;
    if (!Number.isFinite(mean) || !Number.isFinite(areaMm2)) continue;
    const vol = (areaMm2 * mean) / 1000;
    totalVolume += vol;
    totalArea += areaMm2;
    if (!regions) continue;
    for (const v of [a, b, c]) {
      const r = regions.vertexRegion[v]!;
      if (r === NO_REGION) continue;
      volume[r] = volume[r]! + vol / 3;
      area[r] = area[r]! + areaMm2 / 3;
    }
  }
  const sum = new Float64Array(regionCount);
  const count = new Uint32Array(regionCount);
  const min = new Float64Array(regionCount).fill(Infinity);
  const max = new Float64Array(regionCount).fill(-Infinity);
  let valid = 0;
  for (let v = 0; v < reference.vertexCount; v++) {
    const d = displacementMm[v]!;
    if (!Number.isFinite(d)) continue;
    valid++;
    const r = regions ? regions.vertexRegion[v]! : NO_REGION;
    if (r === NO_REGION) continue;
    sum[r] = sum[r]! + d;
    count[r] = count[r]! + 1;
    if (d < min[r]!) min[r] = d;
    if (d > max[r]!) max[r] = d;
  }
  const out: RegionEvolution[] = [];
  for (let r = 0; r < regionCount; r++) {
    const n = count[r]!;
    const lo = min[r]!;
    const hi = max[r]!;
    out.push({
      id: regions!.ids[r]!,
      index: r,
      vertexCount: n,
      areaCm2: area[r]! / 100,
      volumeMl: volume[r]!,
      meanMm: n > 0 ? sum[r]! / n : null,
      minMm: n > 0 ? lo : null,
      maxMm: n > 0 ? hi : null,
      peakMm: n > 0 ? (Math.abs(lo) > Math.abs(hi) ? lo : hi) : null,
    });
  }
  return {
    displacementMm,
    totalVolumeMl: totalVolume,
    totalAreaCm2: totalArea / 100,
    validVertexCount: valid,
    regions: out,
  };
}

export interface BeautyEvolutionOptions {
  readonly regions?: RegionMap | null;
  /** Regions to align on (default DEFAULT_ALIGNMENT_REGIONS); falls back to every vertex when none is available. */
  readonly alignmentRegions?: readonly string[];
  /** Skip the alignment when the heads are already registered. */
  readonly align?: boolean;
}

export interface BeautyEvolution extends EvolutionResult {
  readonly alignment: RigidTransform;
  /** Whether alignment used the chosen regions (false = whole head). */
  readonly alignedOnRegions: boolean;
}

/** Aligns `compared` onto `reference` on stable regions and measures the change. */
export function beautyEvolution(
  reference: ModelMesh,
  compared: ModelMesh,
  options: BeautyEvolutionOptions = {},
): BeautyEvolution {
  if (compared.vertexCount !== reference.vertexCount)
    throw new RangeError('the heads have different topologies');
  const regions = options.regions ?? null;
  let alignment = IDENTITY_TRANSFORM;
  let alignedOnRegions = false;
  let positions = compared.positions;
  if (options.align !== false) {
    let vertices: Uint32Array | undefined;
    if (regions) {
      const chosen = verticesInRegions(regions, options.alignmentRegions ?? DEFAULT_ALIGNMENT_REGIONS);
      if (chosen.length >= 3) {
        vertices = chosen;
        alignedOnRegions = true;
      }
    }
    alignment = rigidAlign(compared.positions, reference.positions, vertices ? { vertices } : {});
    positions = applyRigid(compared.positions, alignment);
  }
  const displacement = normalDisplacementMm(reference, positions);
  return { ...evolutionFromDisplacement(reference, displacement, regions), alignment, alignedOnRegions };
}
