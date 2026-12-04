import {
  CANONICAL_FACE_TRIANGLES_B64,
  CANONICAL_FACE_TRIANGLE_COUNT,
  CANONICAL_FACE_UVS_B64,
  CANONICAL_FACE_VERTEX_COUNT,
} from './canonicalFaceMesh.generated';

/** The MediaPipe face mesh topology: triangles and `mediapipe_face_v1` UVs (decoded once, then shared). */
export interface CanonicalFaceMesh {
  readonly vertexCount: number;
  /** 3 landmark indices per triangle. */
  readonly triangles: Uint16Array;
  /** One (u, v) per landmark in the pack texture layout: u toward the subject's left, v down (PNG rows). */
  readonly uvs: Float32Array;
  /** Unique edges (2 landmark indices each), for the capture screen's mesh hint. */
  readonly edges: Uint16Array;
}

function decodeUint16(b64: string): Uint16Array {
  const bin = atob(b64);
  const out = new Uint16Array(bin.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
  return out;
}

let cached: CanonicalFaceMesh | null = null;

export function canonicalFaceMesh(): CanonicalFaceMesh {
  if (cached) return cached;
  const triangles = decodeUint16(CANONICAL_FACE_TRIANGLES_B64);
  const packedUv = decodeUint16(CANONICAL_FACE_UVS_B64);
  if (
    triangles.length !== CANONICAL_FACE_TRIANGLE_COUNT * 3 ||
    packedUv.length !== CANONICAL_FACE_VERTEX_COUNT * 2
  ) {
    throw new Error('canonical face mesh: corrupted asset');
  }
  const uvs = new Float32Array(packedUv.length);
  for (let i = 0; i < CANONICAL_FACE_VERTEX_COUNT; i++) {
    uvs[i * 2] = (packedUv[i * 2] ?? 0) / 65535;
    // OBJ v points up; textures are stored top row first.
    uvs[i * 2 + 1] = 1 - (packedUv[i * 2 + 1] ?? 0) / 65535;
  }
  const seen = new Set<number>();
  const edges: number[] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = triangles[t + k] ?? 0;
      const b = triangles[t + ((k + 1) % 3)] ?? 0;
      const key = a < b ? a * 1024 + b : b * 1024 + a;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a, b);
      }
    }
  }
  cached = { vertexCount: CANONICAL_FACE_VERTEX_COUNT, triangles, uvs, edges: Uint16Array.from(edges) };
  return cached;
}
