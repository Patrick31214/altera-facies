/**
 * Shared shapes of @af/face3d. Units: positions in metres (+Y up, +Z out of the face, as the face engine writes
 * them); displacements and depths in millimetres; volumes in millilitres (1 ml = 1000 mm³).
 */

export type Vec3 = readonly [number, number, number];

export type Locale = 'pt-BR' | 'en' | 'es';
export type LocalizedLabel = Partial<Record<Locale, string>> & { readonly 'pt-BR': string };

/**
 * A head in model topology: one entry per model vertex (FLAME 2023 Open has 5023), whatever the glTF vertex
 * duplication at UV seams. Vertices the file does not carry are flagged in `present` and hold NaN.
 */
export interface ModelMesh {
  readonly vertexCount: number;
  /** V × 3, metres. */
  readonly positions: Float32Array;
  /** V × 3, unit length (area-weighted from the model triangles); zero for vertices without triangles. */
  readonly normals: Float32Array;
  /** T × 3 model vertex indices (degenerate triangles removed). */
  readonly triangles: Uint32Array;
  /** 1 when the file carries the vertex. */
  readonly present: Uint8Array;
}

/**
 * A point on the head surface, valid for every head of the same topology: the three model vertices of a
 * triangle, barycentric weights and a depth below the skin along the interpolated normal. Structurally identical
 * to `SurfaceAnchor` of the web app's face3d vocabulary.
 */
export interface SurfaceAnchor {
  readonly vertices: readonly [number, number, number];
  readonly barycentric: readonly [number, number, number];
  readonly depthMm: number;
}
