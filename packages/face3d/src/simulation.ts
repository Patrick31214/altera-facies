import { evolutionFromDisplacement } from './evolution';
import { triangleArea, vertexAdjacency, type Adjacency } from './mesh';
import { NO_REGION, type RegionMap } from './regions';
import type { ModelMesh } from './types';

/**
 * Illustrative volume simulation ("simulação ilustrativa"): turns "+0,4 ml in the upper lip" into a smooth
 * displacement along the normals. Each region gets a bump that is flat inside and fades to zero towards its
 * border (smoothstep over a few vertex rings), and the bump heights are solved together so that the volume
 * Beauty Evolution would measure for each region equals the request exactly (overlaps at shared borders included).
 * It illustrates a plan; it never predicts a result, and the UI always labels it as such.
 */

export interface VolumeTarget {
  readonly regionId: string;
  /** Millilitres; negative values illustrate a reduction. */
  readonly volumeMl: number;
}

export interface SimulationOptions {
  /** Vertex rings over which a bump fades out at the region border (default 3). */
  readonly falloffRings?: number;
}

export interface RegionSimulation {
  readonly regionId: string;
  readonly requestedMl: number;
  /** Volume measured on the result (Beauty Evolution method). */
  readonly achievedMl: number;
  /** False when the head has no vertices in that region (nothing is simulated there). */
  readonly available: boolean;
}

export interface SimulationResult {
  /** Per model vertex, mm along the normal (NaN for vertices the head does not carry). */
  readonly displacementMm: Float32Array;
  readonly regions: readonly RegionSimulation[];
  readonly maxAbsMm: number;
}

const adjacencyCache = new WeakMap<Uint32Array, Adjacency>();

function adjacencyOf(mesh: ModelMesh): Adjacency {
  let adjacency = adjacencyCache.get(mesh.triangles);
  if (!adjacency) {
    adjacency = vertexAdjacency(mesh.triangles, mesh.vertexCount);
    adjacencyCache.set(mesh.triangles, adjacency);
  }
  return adjacency;
}

/** Weights in [0, 1] over one region: 0 outside, rising with the ring distance from the border. */
export function regionFalloff(mesh: ModelMesh, regions: RegionMap, index: number, rings = 3): Float32Array {
  if (!(rings >= 1)) throw new RangeError('falloffRings must be at least 1');
  const { offsets, neighbours } = adjacencyOf(mesh);
  const V = mesh.vertexCount;
  const inside = (v: number) =>
    regions.vertexRegion[v] === index &&
    mesh.present[v] === 1 &&
    mesh.normals[v * 3]! ** 2 + mesh.normals[v * 3 + 1]! ** 2 + mesh.normals[v * 3 + 2]! ** 2 > 0.5;
  const dist = new Float32Array(V).fill(Infinity);
  const queue = new Uint32Array(V);
  let head = 0;
  let tail = 0;
  for (let v = 0; v < V; v++) {
    if (!inside(v)) {
      dist[v] = 0;
      queue[tail++] = v;
    }
  }
  while (head < tail) {
    const v = queue[head++]!;
    for (let k = offsets[v]!; k < offsets[v + 1]!; k++) {
      const n = neighbours[k]!;
      if (dist[n] === Infinity) {
        dist[n] = dist[v]! + 1;
        queue[tail++] = n;
      }
    }
  }
  const weights = new Float32Array(V);
  for (let v = 0; v < V; v++) {
    if (!inside(v)) continue;
    const x = Math.min(1, dist[v]! / rings);
    weights[v] = x * x * (3 - 2 * x);
  }
  return weights;
}

/** Solves A·x = b in place (Gaussian elimination with partial pivoting); null when singular. */
export function solveLinear(A: Float64Array[], b: Float64Array): Float64Array | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[pivot]![col]!)) pivot = r;
    if (Math.abs(A[pivot]![col]!) < 1e-15) return null;
    if (pivot !== col) {
      [A[col], A[pivot]] = [A[pivot]!, A[col]!];
      [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    }
    for (let r = col + 1; r < n; r++) {
      const f = A[r]![col]! / A[col]![col]!;
      for (let c = col; c < n; c++) A[r]![c] = A[r]![c]! - f * A[col]![c]!;
      b[r] = b[r]! - f * b[col]!;
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]!;
    for (let c = r + 1; c < n; c++) s -= A[r]![c]! * x[c]!;
    x[r] = s / A[r]![r]!;
  }
  return x;
}

export function simulateVolumes(
  mesh: ModelMesh,
  regions: RegionMap,
  targets: readonly VolumeTarget[],
  options: SimulationOptions = {},
): SimulationResult {
  if (regions.vertexRegion.length !== mesh.vertexCount)
    throw new RangeError('the region map belongs to another topology');
  const rings = options.falloffRings ?? 3;
  const merged = new Map<number, number>();
  const requested = new Map<string, number>();
  for (const target of targets) {
    if (!Number.isFinite(target.volumeMl)) throw new RangeError(`invalid volume for ${target.regionId}`);
    requested.set(target.regionId, (requested.get(target.regionId) ?? 0) + target.volumeMl);
    const index = regions.ids.indexOf(target.regionId);
    if (index >= 0) merged.set(index, (merged.get(index) ?? 0) + target.volumeMl);
  }
  // One profile per region with a non-zero request and at least one weighted vertex.
  const profiles: { index: number; ml: number; weights: Float32Array }[] = [];
  for (const [index, ml] of merged) {
    if (ml === 0) continue;
    const weights = regionFalloff(mesh, regions, index, rings);
    if (weights.some((w) => w > 0)) profiles.push({ index, ml, weights });
  }
  const K = profiles.length;
  const slot = new Int32Array(256).fill(-1);
  profiles.forEach((p, k) => (slot[p.index] = k));
  // M[r][s]: volume (ml) attributed to profile r's region by a 1 mm-high profile s.
  const M = Array.from({ length: K }, () => new Float64Array(K));
  const tris = mesh.triangles;
  for (let t = 0; t < tris.length / 3; t++) {
    const corners = [tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!];
    const owners = corners.map((v) => {
      const r = regions.vertexRegion[v]!;
      return r === NO_REGION ? -1 : slot[r]!;
    });
    if (owners.every((o) => o < 0)) continue;
    const areaMm2 = triangleArea(mesh.positions, tris, t) * 1e6;
    if (!Number.isFinite(areaMm2)) continue;
    for (let s = 0; s < K; s++) {
      const w = profiles[s]!.weights;
      const mean = (w[corners[0]!]! + w[corners[1]!]! + w[corners[2]!]!) / 3;
      if (mean === 0) continue;
      const share = (areaMm2 * mean) / 1000 / 3;
      for (const o of owners) if (o >= 0) M[o]![s] = M[o]![s]! + share;
    }
  }
  // Profiles that carry no measurable volume (zero-area support) cannot be solved for: they stay flat.
  const solvable = profiles.map((_, s) => M[s]![s]! > 1e-12);
  const heights =
    solveLinear(
      M.map((row, r) =>
        solvable[r] ? row.map((v, s) => (solvable[s] ? v : 0)) : row.map((_, s) => (s === r ? 1 : 0)),
      ),
      Float64Array.from(profiles.map((p, s) => (solvable[s] ? p.ml : 0))),
    ) ?? new Float64Array(K);
  profiles.forEach((p, s) => {
    if (!solvable[s]) slot[p.index] = -1;
  });
  const displacementMm = new Float32Array(mesh.vertexCount);
  let maxAbsMm = 0;
  for (let v = 0; v < mesh.vertexCount; v++) {
    if (!mesh.present[v]) {
      displacementMm[v] = Number.NaN;
      continue;
    }
    let d = 0;
    for (let s = 0; s < K; s++) d += heights[s]! * profiles[s]!.weights[v]!;
    displacementMm[v] = d;
    if (Math.abs(d) > maxAbsMm) maxAbsMm = Math.abs(d);
  }
  const measured = evolutionFromDisplacement(mesh, displacementMm, regions);
  const result: RegionSimulation[] = [];
  for (const [regionId, requestedMl] of requested) {
    const index = regions.ids.indexOf(regionId);
    const available = index >= 0 && (requestedMl === 0 || slot[index]! >= 0);
    result.push({
      regionId,
      requestedMl,
      achievedMl: index >= 0 ? measured.regions[index]!.volumeMl : 0,
      available,
    });
  }
  return { displacementMm, regions: result, maxAbsMm };
}

/** Positions moved along the normals by a per-vertex displacement (mm). NaN displacements leave the vertex. */
export function displaceAlongNormals(
  mesh: ModelMesh,
  displacementMm: Float32Array,
  out: Float32Array = new Float32Array(mesh.positions.length),
): Float32Array {
  if (displacementMm.length !== mesh.vertexCount) throw new RangeError('one displacement per vertex');
  if (out.length !== mesh.positions.length) throw new RangeError('output must match the positions');
  for (let v = 0; v < mesh.vertexCount; v++) {
    const raw = displacementMm[v]!;
    const d = Number.isFinite(raw) ? raw / 1000 : 0;
    for (let a = 0; a < 3; a++) out[v * 3 + a] = mesh.positions[v * 3 + a]! + mesh.normals[v * 3 + a]! * d;
  }
  return out;
}
