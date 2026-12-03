import type { ModelMesh } from './types';

/**
 * Area-weighted vertex normals: the sum of the (unnormalised) cross products of the incident triangles, then
 * normalised. Triangles with a missing corner (NaN) are skipped; vertices without a valid triangle get (0, 0, 0).
 */
export function computeVertexNormals(
  positions: Float32Array,
  triangles: Uint32Array,
  vertexCount: number,
  out: Float32Array = new Float32Array(vertexCount * 3),
): Float32Array {
  if (out.length !== vertexCount * 3) throw new RangeError('normals buffer must hold vertexCount × 3 values');
  const acc = new Float64Array(vertexCount * 3);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t]! * 3;
    const b = triangles[t + 1]! * 3;
    const c = triangles[t + 2]! * 3;
    const ux = positions[b]! - positions[a]!;
    const uy = positions[b + 1]! - positions[a + 1]!;
    const uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!;
    const vy = positions[c + 1]! - positions[a + 1]!;
    const vz = positions[c + 2]! - positions[a + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (!Number.isFinite(nx + ny + nz)) continue;
    for (const k of [a, b, c]) {
      acc[k] = acc[k]! + nx;
      acc[k + 1] = acc[k + 1]! + ny;
      acc[k + 2] = acc[k + 2]! + nz;
    }
  }
  for (let i = 0; i < vertexCount * 3; i += 3) {
    const len = Math.hypot(acc[i]!, acc[i + 1]!, acc[i + 2]!);
    const inv = len > 0 ? 1 / len : 0;
    out[i] = acc[i]! * inv;
    out[i + 1] = acc[i + 1]! * inv;
    out[i + 2] = acc[i + 2]! * inv;
  }
  return out;
}

/** Area of triangle `t` (index into the triangle list) in m², NaN when a corner is missing. */
export function triangleArea(positions: Float32Array, triangles: Uint32Array, t: number): number {
  const a = triangles[t * 3]! * 3;
  const b = triangles[t * 3 + 1]! * 3;
  const c = triangles[t * 3 + 2]! * 3;
  const ux = positions[b]! - positions[a]!;
  const uy = positions[b + 1]! - positions[a + 1]!;
  const uz = positions[b + 2]! - positions[a + 2]!;
  const vx = positions[c]! - positions[a]!;
  const vy = positions[c + 1]! - positions[a + 1]!;
  const vz = positions[c + 2]! - positions[a + 2]!;
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

/**
 * Folds a glTF primitive (vertices duplicated at UV seams) into the model topology using the per-vertex model
 * index (`_MODEL_VERTEX`). The first glTF vertex of each model vertex gives its position; degenerate triangles
 * (two corners on the same model vertex) are dropped.
 */
export function buildModelMesh(
  gltfPositions: ArrayLike<number>,
  gltfToModel: ArrayLike<number>,
  gltfIndices: ArrayLike<number> | null,
  vertexCount: number,
): ModelMesh {
  const gltfCount = gltfToModel.length;
  if (gltfPositions.length !== gltfCount * 3) {
    throw new RangeError('positions and model vertex indices disagree on the vertex count');
  }
  const positions = new Float32Array(vertexCount * 3).fill(Number.NaN);
  const present = new Uint8Array(vertexCount);
  for (let i = 0; i < gltfCount; i++) {
    const m = gltfToModel[i]!;
    if (!Number.isInteger(m) || m < 0 || m >= vertexCount) {
      throw new RangeError(`model vertex index ${m} out of range`);
    }
    if (present[m]) continue;
    present[m] = 1;
    positions[m * 3] = gltfPositions[i * 3]!;
    positions[m * 3 + 1] = gltfPositions[i * 3 + 1]!;
    positions[m * 3 + 2] = gltfPositions[i * 3 + 2]!;
  }
  const indexCount = gltfIndices ? gltfIndices.length : gltfCount;
  if (indexCount % 3 !== 0) throw new RangeError('triangle list length must be a multiple of 3');
  const tris = new Uint32Array(indexCount);
  let n = 0;
  for (let t = 0; t < indexCount; t += 3) {
    const ia = gltfIndices ? gltfIndices[t]! : t;
    const ib = gltfIndices ? gltfIndices[t + 1]! : t + 1;
    const ic = gltfIndices ? gltfIndices[t + 2]! : t + 2;
    if (ia >= gltfCount || ib >= gltfCount || ic >= gltfCount) throw new RangeError('index out of range');
    const a = gltfToModel[ia]!;
    const b = gltfToModel[ib]!;
    const c = gltfToModel[ic]!;
    if (a === b || b === c || a === c) continue;
    tris[n++] = a;
    tris[n++] = b;
    tris[n++] = c;
  }
  const triangles = tris.slice(0, n);
  const normals = computeVertexNormals(positions, triangles, vertexCount);
  return { vertexCount, positions, normals, triangles, present };
}

/** A copy of `mesh` with new positions (same topology), normals recomputed. */
export function withPositions(mesh: ModelMesh, positions: Float32Array): ModelMesh {
  if (positions.length !== mesh.vertexCount * 3)
    throw new RangeError('positions must hold vertexCount × 3 values');
  return {
    vertexCount: mesh.vertexCount,
    positions,
    normals: computeVertexNormals(positions, mesh.triangles, mesh.vertexCount),
    triangles: mesh.triangles,
    present: mesh.present,
  };
}

/** Vertex adjacency in compressed sparse rows: neighbours of v are `neighbours[offsets[v] .. offsets[v + 1])`. */
export interface Adjacency {
  readonly offsets: Uint32Array;
  readonly neighbours: Uint32Array;
}

export function vertexAdjacency(triangles: Uint32Array, vertexCount: number): Adjacency {
  const sets: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t]!;
    const b = triangles[t + 1]!;
    const c = triangles[t + 2]!;
    sets[a]!.add(b).add(c);
    sets[b]!.add(a).add(c);
    sets[c]!.add(a).add(b);
  }
  const offsets = new Uint32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) offsets[v + 1] = offsets[v]! + sets[v]!.size;
  const neighbours = new Uint32Array(offsets[vertexCount]!);
  for (let v = 0; v < vertexCount; v++) {
    let k = offsets[v]!;
    for (const n of sets[v]!) neighbours[k++] = n;
  }
  return { offsets, neighbours };
}
