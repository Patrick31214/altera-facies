import { NO_REGION, type RegionMap } from './regions';
import type { ModelMesh, SurfaceAnchor, Vec3 } from './types';

/**
 * Surface anchors: a point defined on the model topology (three model vertices + barycentric weights + a depth
 * below the skin), so the same planned point or structure callout lands on the right spot of any head with that
 * topology — this session's scan, a later one, or a built-in model.
 */

/** Layout of `evaluateAnchor` output: surface point (3), unit normal (3), point at depth (3). */
export const ANCHOR_STRIDE = 9;

/**
 * Writes the surface point, the interpolated unit normal and the point `depthMm` below the surface into `out` at
 * `offset` (ANCHOR_STRIDE values). Returns false (and writes NaN) when a vertex is missing. Allocation-free.
 */
export function evaluateAnchor(
  positions: Float32Array,
  normals: Float32Array,
  anchor: SurfaceAnchor,
  out: Float32Array | Float64Array,
  offset = 0,
): boolean {
  const [a, b, c] = anchor.vertices;
  const [wa, wb, wc] = anchor.barycentric;
  for (let k = 0; k < 3; k++) {
    out[offset + k] = positions[a * 3 + k]! * wa + positions[b * 3 + k]! * wb + positions[c * 3 + k]! * wc;
  }
  let nx = normals[a * 3]! * wa + normals[b * 3]! * wb + normals[c * 3]! * wc;
  let ny = normals[a * 3 + 1]! * wa + normals[b * 3 + 1]! * wb + normals[c * 3 + 1]! * wc;
  let nz = normals[a * 3 + 2]! * wa + normals[b * 3 + 2]! * wb + normals[c * 3 + 2]! * wc;
  const len = Math.hypot(nx, ny, nz);
  const valid = Number.isFinite(out[offset]! + out[offset + 1]! + out[offset + 2]!) && len > 1e-9;
  if (!valid) {
    out.fill(Number.NaN, offset, offset + ANCHOR_STRIDE);
    return false;
  }
  nx /= len;
  ny /= len;
  nz /= len;
  out[offset + 3] = nx;
  out[offset + 4] = ny;
  out[offset + 5] = nz;
  const depth = anchor.depthMm / 1000;
  out[offset + 6] = out[offset]! - nx * depth;
  out[offset + 7] = out[offset + 1]! - ny * depth;
  out[offset + 8] = out[offset + 2]! - nz * depth;
  return true;
}

export interface AnchorPoint {
  /** On the skin. */
  readonly surface: Vec3;
  readonly normal: Vec3;
  /** `depthMm` below the skin along the normal. */
  readonly position: Vec3;
}

/** Convenience form of `evaluateAnchor`; null when the anchor touches a missing vertex. */
export function anchorPoint(mesh: ModelMesh, anchor: SurfaceAnchor): AnchorPoint | null {
  assertAnchor(anchor, mesh.vertexCount);
  const out = new Float64Array(ANCHOR_STRIDE);
  if (!evaluateAnchor(mesh.positions, mesh.normals, anchor, out)) return null;
  return {
    surface: [out[0]!, out[1]!, out[2]!],
    normal: [out[3]!, out[4]!, out[5]!],
    position: [out[6]!, out[7]!, out[8]!],
  };
}

export function isValidAnchor(anchor: SurfaceAnchor, vertexCount: number): boolean {
  const { vertices, barycentric, depthMm } = anchor;
  if (vertices.length !== 3 || barycentric.length !== 3) return false;
  if (!vertices.every((v) => Number.isInteger(v) && v >= 0 && v < vertexCount)) return false;
  if (!barycentric.every((w) => Number.isFinite(w) && w >= -1e-6 && w <= 1 + 1e-6)) return false;
  if (Math.abs(barycentric[0] + barycentric[1] + barycentric[2] - 1) > 1e-4) return false;
  return Number.isFinite(depthMm) && depthMm >= 0;
}

function assertAnchor(anchor: SurfaceAnchor, vertexCount: number) {
  if (!isValidAnchor(anchor, vertexCount)) throw new RangeError('invalid surface anchor for this topology');
}

/** Clamps and renormalises barycentric weights. */
function normalise(u: number, v: number, w: number): [number, number, number] {
  const a = Math.max(0, u);
  const b = Math.max(0, v);
  const c = Math.max(0, w);
  const s = a + b + c;
  return s > 0 ? [a / s, b / s, c / s] : [1 / 3, 1 / 3, 1 / 3];
}

/** Anchor from a hit on a model triangle (corners a, b, c; weights of b and c are u and v). */
export function anchorFromModelTriangle(
  a: number,
  b: number,
  c: number,
  u: number,
  v: number,
  depthMm = 0,
): SurfaceAnchor {
  return { vertices: [a, b, c], barycentric: normalise(1 - u - v, u, v), depthMm: Math.max(0, depthMm) };
}

/** Anchor from a hit on a glTF triangle (glTF vertex indices), through `_MODEL_VERTEX`. */
export function anchorFromGltfTriangle(
  gltfToModel: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
  u: number,
  v: number,
  depthMm = 0,
): SurfaceAnchor {
  return anchorFromModelTriangle(gltfToModel[ia]!, gltfToModel[ib]!, gltfToModel[ic]!, u, v, depthMm);
}

/** The same anchor at another depth below the skin (never above it). */
export function withDepth(anchor: SurfaceAnchor, depthMm: number): SurfaceAnchor {
  return { vertices: anchor.vertices, barycentric: anchor.barycentric, depthMm: Math.max(0, depthMm) };
}

/** Region of the anchor: the region of its heaviest corner that has one, or null. */
export function anchorRegion(anchor: SurfaceAnchor, regions: RegionMap): string | null {
  const order = [0, 1, 2].sort((i, j) => anchor.barycentric[j]! - anchor.barycentric[i]!);
  for (const k of order) {
    const r = regions.vertexRegion[anchor.vertices[k]!];
    if (r !== undefined && r !== NO_REGION) return regions.ids[r] ?? null;
  }
  return null;
}

/** Closest point on triangle abc to p (Ericson, Real-Time Collision Detection §5.1.5); returns weights of a, b, c. */
export function closestPointBarycentric(p: Vec3, a: Vec3, b: Vec3, c: Vec3): [number, number, number] {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [1 - v, v, 0];
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [1 - w, 0, w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [1 - v - w, v, w];
}

export interface ClosestAnchor {
  readonly anchor: SurfaceAnchor;
  /** Distance from the point to the surface, metres. */
  readonly distance: number;
}

/**
 * The surface anchor closest to a point (e.g. an engine anchor's `surfacePoint`), with the given depth. Linear in
 * the triangle count: meant for one-off conversions at load time, not per frame.
 */
export function anchorFromPoint(mesh: ModelMesh, point: Vec3, depthMm = 0): ClosestAnchor | null {
  const { positions, triangles } = mesh;
  let best: ClosestAnchor | null = null;
  const vertex = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let t = 0; t < triangles.length; t += 3) {
    const ia = triangles[t]!;
    const ib = triangles[t + 1]!;
    const ic = triangles[t + 2]!;
    const a = vertex(ia);
    const b = vertex(ib);
    const c = vertex(ic);
    if (![...a, ...b, ...c].every(Number.isFinite)) continue;
    const w = closestPointBarycentric(point, a, b, c);
    const q: Vec3 = [
      a[0] * w[0] + b[0] * w[1] + c[0] * w[2],
      a[1] * w[0] + b[1] * w[1] + c[1] * w[2],
      a[2] * w[0] + b[2] * w[1] + c[2] * w[2],
    ];
    const distance = Math.hypot(q[0] - point[0], q[1] - point[1], q[2] - point[2]);
    if (!best || distance < best.distance) {
      best = { anchor: { vertices: [ia, ib, ic], barycentric: w, depthMm: Math.max(0, depthMm) }, distance };
    }
  }
  return best;
}

export interface AnchorCandidate {
  readonly id: string;
  readonly position: Vec3;
}

/** The candidate nearest to `point` within `maxDistance` metres (ties keep the first), or null. */
export function nearestAnchor(
  candidates: readonly AnchorCandidate[],
  point: Vec3,
  maxDistance = Infinity,
): { id: string; distance: number } | null {
  let best: { id: string; distance: number } | null = null;
  for (const candidate of candidates) {
    const d = Math.hypot(
      candidate.position[0] - point[0],
      candidate.position[1] - point[1],
      candidate.position[2] - point[2],
    );
    if (d <= maxDistance && (!best || d < best.distance)) best = { id: candidate.id, distance: d };
  }
  return best;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
