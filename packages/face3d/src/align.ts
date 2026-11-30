import type { RegionMap } from './regions';

/**
 * Rigid alignment (rotation + translation, no scale) of two heads of the same topology, as Kabsch/Umeyama with
 * the scale fixed at 1. Solved with Horn's closed-form quaternion method (the largest eigenvector of a symmetric
 * 4 × 4 matrix), which always yields a proper rotation — no reflection case to repair.
 */

export interface RigidTransform {
  /** 3 × 3 rotation, row-major. */
  readonly rotation: Float64Array;
  /** Metres. */
  readonly translation: Float64Array;
  /** Root-mean-square distance between the aligned reference vertices and the target, in mm. */
  readonly rmsMm: number;
  /** Number of vertex pairs used. */
  readonly count: number;
}

export interface AlignOptions {
  /** Vertices to align on (e.g. stable regions: forehead, nose, ears). Default: every vertex. */
  readonly vertices?: ArrayLike<number>;
  /** Optional per-model-vertex weights (≥ 0). */
  readonly weights?: ArrayLike<number>;
}

/** Regions that change least between aesthetic sessions; Beauty Evolution aligns on them by default. */
export const DEFAULT_ALIGNMENT_REGIONS: readonly string[] = ['forehead', 'nose', 'scalp_ears'];

export const IDENTITY_TRANSFORM: RigidTransform = {
  rotation: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
  translation: new Float64Array(3),
  rmsMm: 0,
  count: 0,
};

/** Finds R, t minimising Σ w‖R·source_i + t − target_i‖² over the chosen vertices (NaN pairs are skipped). */
export function rigidAlign(
  source: Float32Array,
  target: Float32Array,
  options: AlignOptions = {},
): RigidTransform {
  if (source.length !== target.length || source.length % 3 !== 0) {
    throw new RangeError('source and target must have the same vertex count');
  }
  const vertexCount = source.length / 3;
  const pick = options.vertices;
  const n = pick ? pick.length : vertexCount;
  const weights = options.weights;
  let sw = 0;
  const cs = [0, 0, 0];
  const ct = [0, 0, 0];
  const usable = (v: number) => {
    if (v < 0 || v >= vertexCount) throw new RangeError(`vertex ${v} out of range`);
    const w = weights ? weights[v]! : 1;
    if (!(w > 0)) return 0;
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(source[v * 3 + a]!) || !Number.isFinite(target[v * 3 + a]!)) return 0;
    }
    return w;
  };
  let count = 0;
  for (let i = 0; i < n; i++) {
    const v = pick ? pick[i]! : i;
    const w = usable(v);
    if (w === 0) continue;
    count++;
    sw += w;
    for (let a = 0; a < 3; a++) {
      cs[a] = cs[a]! + w * source[v * 3 + a]!;
      ct[a] = ct[a]! + w * target[v * 3 + a]!;
    }
  }
  if (count < 3) throw new RangeError('rigid alignment needs at least 3 valid vertex pairs');
  for (let a = 0; a < 3; a++) {
    cs[a] = cs[a]! / sw;
    ct[a] = ct[a]! / sw;
  }
  // Cross-covariance S[a][b] = Σ w (s_a − c̄s_a)(t_b − c̄t_b).
  const S = new Float64Array(9);
  for (let i = 0; i < n; i++) {
    const v = pick ? pick[i]! : i;
    const w = usable(v);
    if (w === 0) continue;
    for (let a = 0; a < 3; a++) {
      const sa = source[v * 3 + a]! - cs[a]!;
      for (let b = 0; b < 3; b++) S[a * 3 + b] = S[a * 3 + b]! + w * sa * (target[v * 3 + b]! - ct[b]!);
    }
  }
  const sxx = S[0]!;
  const sxy = S[1]!;
  const sxz = S[2]!;
  const syx = S[3]!;
  const syy = S[4]!;
  const syz = S[5]!;
  const szx = S[6]!;
  const szy = S[7]!;
  const szz = S[8]!;
  // Horn (1987), eq. 4×4 symmetric N.
  const N = [
    [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
    [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
    [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
    [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
  ];
  const q = largestEigenvector4(N);
  const rotation = quaternionToMatrix(q[0], q[1], q[2], q[3]);
  const translation = new Float64Array(3);
  for (let a = 0; a < 3; a++) {
    translation[a] =
      ct[a]! - (rotation[a * 3]! * cs[0]! + rotation[a * 3 + 1]! * cs[1]! + rotation[a * 3 + 2]! * cs[2]!);
  }
  let se = 0;
  for (let i = 0; i < n; i++) {
    const v = pick ? pick[i]! : i;
    const w = usable(v);
    if (w === 0) continue;
    const x = source[v * 3]!;
    const y = source[v * 3 + 1]!;
    const z = source[v * 3 + 2]!;
    for (let a = 0; a < 3; a++) {
      const p = rotation[a * 3]! * x + rotation[a * 3 + 1]! * y + rotation[a * 3 + 2]! * z + translation[a]!;
      se += w * (p - target[v * 3 + a]!) ** 2;
    }
  }
  return { rotation, translation, rmsMm: Math.sqrt(se / sw) * 1000, count };
}

/** Applies a rigid transform to V × 3 positions (NaN stays NaN). */
export function applyRigid(
  positions: Float32Array,
  transform: RigidTransform,
  out: Float32Array = new Float32Array(positions.length),
): Float32Array {
  if (out.length !== positions.length) throw new RangeError('output must match the input length');
  const r = transform.rotation;
  const t = transform.translation;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    out[i] = r[0]! * x + r[1]! * y + r[2]! * z + t[0]!;
    out[i + 1] = r[3]! * x + r[4]! * y + r[5]! * z + t[1]!;
    out[i + 2] = r[6]! * x + r[7]! * y + r[8]! * z + t[2]!;
  }
  return out;
}

/** Model vertices belonging to any of the given regions (unknown ids are ignored). */
export function verticesInRegions(regions: RegionMap, ids: readonly string[]): Uint32Array {
  const wanted = new Uint8Array(256);
  for (const id of ids) {
    const index = regions.ids.indexOf(id);
    if (index >= 0) wanted[index] = 1;
  }
  const out: number[] = [];
  for (let v = 0; v < regions.vertexRegion.length; v++) {
    if (wanted[regions.vertexRegion[v]!]) out.push(v);
  }
  return Uint32Array.from(out);
}

export function quaternionToMatrix(w: number, x: number, y: number, z: number): Float64Array {
  const len = Math.hypot(w, x, y, z);
  w /= len;
  x /= len;
  y /= len;
  z /= len;
  return Float64Array.of(
    w * w + x * x - y * y - z * z,
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    w * w - x * x + y * y - z * z,
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    w * w - x * x - y * y + z * z,
  );
}

/** Cyclic Jacobi eigen-decomposition of a symmetric 4 × 4 matrix; returns the eigenvector of the largest eigenvalue. */
export function largestEigenvector4(
  matrix: readonly (readonly number[])[],
): [number, number, number, number] {
  const a = matrix.map((row) => [...row]);
  const v = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) off += a[p]![q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        const apq = a[p]![q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (a[i]![i]! > a[best]![best]!) best = i;
  return [v[0]![best]!, v[1]![best]!, v[2]![best]!, v[3]![best]!];
}
