import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { buildModelMesh } from '../mesh';
import type { RegionMap } from '../regions';
import type { ModelMesh } from '../types';

export const FIXTURE_HEAD = path.join(
  import.meta.dirname,
  '../../../../apps/web/e2e/fixtures/face3d/synthetic_head.glb',
);

export function readFixture(): Uint8Array {
  return new Uint8Array(readFileSync(FIXTURE_HEAD));
}

/** A flat n × n grid in the XY plane (normals +Z), `size` metres wide, centred on the origin. */
export function gridMesh(n: number, size = 0.1): ModelMesh {
  const positions: number[] = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) positions.push((i / n - 0.5) * size, (j / n - 0.5) * size, 0);
  }
  const indices: number[] = [];
  const at = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++)
      indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  }
  const count = (n + 1) * (n + 1);
  return buildModelMesh(
    Float32Array.from(positions),
    Uint32Array.from({ length: count }, (_, i) => i),
    Uint32Array.from(indices),
    count,
  );
}

/** A closed, welded UV sphere (outward normals). */
export function sphereMesh(stacks: number, slices: number, radius = 0.1): ModelMesh {
  const positions: number[] = [0, radius, 0];
  for (let s = 1; s < stacks; s++) {
    const phi = (s / stacks) * Math.PI;
    for (let k = 0; k < slices; k++) {
      const theta = (k / slices) * 2 * Math.PI;
      positions.push(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.cos(phi),
        radius * Math.sin(phi) * Math.sin(theta),
      );
    }
  }
  positions.push(0, -radius, 0);
  const bottom = positions.length / 3 - 1;
  const ring = (s: number, k: number) => 1 + (s - 1) * slices + (k % slices);
  const indices: number[] = [];
  for (let k = 0; k < slices; k++) indices.push(0, ring(1, k + 1), ring(1, k));
  for (let s = 1; s < stacks - 1; s++) {
    for (let k = 0; k < slices; k++) {
      indices.push(
        ring(s, k),
        ring(s, k + 1),
        ring(s + 1, k + 1),
        ring(s, k),
        ring(s + 1, k + 1),
        ring(s + 1, k),
      );
    }
  }
  for (let k = 0; k < slices; k++) indices.push(ring(stacks - 1, k), ring(stacks - 1, k + 1), bottom);
  const count = positions.length / 3;
  return buildModelMesh(
    Float32Array.from(positions),
    Uint32Array.from({ length: count }, (_, i) => i),
    Uint32Array.from(indices),
    count,
  );
}

/** A region map from a per-vertex classifier. */
export function regionMapOf(
  mesh: ModelMesh,
  ids: string[],
  classify: (x: number, y: number, z: number) => number,
): RegionMap {
  const vertexRegion = new Uint8Array(mesh.vertexCount);
  for (let v = 0; v < mesh.vertexCount; v++) {
    vertexRegion[v] = classify(
      mesh.positions[v * 3]!,
      mesh.positions[v * 3 + 1]!,
      mesh.positions[v * 3 + 2]!,
    );
  }
  return { ids, regions: ids.map((id) => ({ id, label: { 'pt-BR': id } })), vertexRegion };
}

export interface ViewSpec {
  bytes: Uint8Array;
  stride?: number;
  count?: number;
  /** Compress with EXT_meshopt_compression in this mode. */
  meshopt?: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
}

function align4(n: number) {
  return (n + 3) & ~3;
}

/** Assembles a GLB: each view is stored raw in buffer 0, or compressed with a fallback buffer 1 entry. */
export async function buildGlb(
  json: Record<string, unknown>,
  views: ViewSpec[],
  patch?: (full: Record<string, unknown>) => void,
): Promise<Uint8Array> {
  await MeshoptEncoder.ready;
  const chunks: Uint8Array[] = [];
  let binLength = 0;
  let fallback = 0;
  const bufferViews = views.map((view) => {
    if (view.meshopt) {
      const encoded = MeshoptEncoder.encodeGltfBuffer(view.bytes, view.count!, view.stride!, view.meshopt);
      const entry = {
        buffer: 1,
        byteOffset: fallback,
        byteLength: view.bytes.byteLength,
        byteStride: view.meshopt === 'ATTRIBUTES' ? view.stride : undefined,
        extensions: {
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: binLength,
            byteLength: encoded.byteLength,
            byteStride: view.stride,
            count: view.count,
            mode: view.meshopt,
          },
        },
      };
      fallback += align4(view.bytes.byteLength);
      chunks.push(encoded);
      binLength += encoded.byteLength;
      const pad = align4(binLength) - binLength;
      if (pad) {
        chunks.push(new Uint8Array(pad));
        binLength += pad;
      }
      return entry;
    }
    const entry = {
      buffer: 0,
      byteOffset: binLength,
      byteLength: view.bytes.byteLength,
      byteStride: view.stride,
    };
    chunks.push(view.bytes);
    binLength += view.bytes.byteLength;
    const pad = align4(binLength) - binLength;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      binLength += pad;
    }
    return entry;
  });
  const buffers: Record<string, unknown>[] = [{ byteLength: binLength }];
  if (fallback > 0)
    buffers.push({ byteLength: fallback, extensions: { EXT_meshopt_compression: { fallback: true } } });
  const full: Record<string, unknown> = { asset: { version: '2.0' }, bufferViews, buffers, ...json };
  patch?.(full);
  return glbFromParts(new TextEncoder().encode(JSON.stringify(full)), concat(chunks));
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** Raw GLB container from a JSON chunk and an optional binary chunk (both padded). */
export function glbFromParts(
  jsonBytes: Uint8Array,
  bin: Uint8Array | null,
  extraChunks: { type: number; bytes: Uint8Array }[] = [],
): Uint8Array {
  const jsonPadded = new Uint8Array(align4(jsonBytes.byteLength)).fill(0x20);
  jsonPadded.set(jsonBytes);
  const parts: Uint8Array[] = [];
  const header = new Uint8Array(12);
  parts.push(header);
  const chunk = (type: number, bytes: Uint8Array) => {
    const h = new Uint8Array(8);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, bytes.byteLength, true);
    dv.setUint32(4, type, true);
    parts.push(h, bytes);
  };
  chunk(0x4e4f534a, jsonPadded);
  for (const extra of extraChunks) chunk(extra.type, extra.bytes);
  if (bin) {
    const padded = new Uint8Array(align4(bin.byteLength));
    padded.set(bin);
    chunk(0x004e4942, padded);
  }
  const out = concat(parts);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.byteLength, true);
  return out;
}

export function bytesOf(array: Float32Array | Uint32Array | Uint16Array | Uint8Array): Uint8Array {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

/**
 * A small head-like GLB: a quad split in two triangles with 6 glTF vertices (seam duplicates) over 4 model
 * vertices. `overrides` patch the JSON to build invalid variants.
 */
export async function tinyHeadGlb(
  options: {
    compress?: boolean;
    modelVertexType?: 'float' | 'ushort';
    json?: (json: Record<string, unknown>) => void;
    indices?: boolean;
  } = {},
): Promise<Uint8Array> {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  const model = [0, 1, 2, 0, 2, 3];
  const modelBytes =
    options.modelVertexType === 'ushort'
      ? bytesOf(Uint16Array.from([...model, 0, 0].slice(0, 6)))
      : bytesOf(Float32Array.from(model));
  const indices = Uint16Array.from([0, 1, 2, 3, 4, 5]);
  const compress = options.compress ?? true;
  const views: ViewSpec[] = [
    { bytes: bytesOf(positions), stride: 12, count: 6, meshopt: compress ? 'ATTRIBUTES' : undefined },
    {
      bytes: modelBytes,
      stride: options.modelVertexType === 'ushort' ? 2 : 4,
      count: 6,
      meshopt: compress && options.modelVertexType !== 'ushort' ? 'ATTRIBUTES' : undefined,
    },
    { bytes: bytesOf(indices), stride: 2, count: 6, meshopt: compress ? 'TRIANGLES' : undefined },
  ];
  const withIndices = options.indices ?? true;
  const json: Record<string, unknown> = {
    extensionsUsed: ['EXT_meshopt_compression', 'MSFT_lod'],
    extensionsRequired: compress ? ['EXT_meshopt_compression'] : [],
    scene: 0,
    scenes: [{ nodes: [0], extras: { source: 'model_female', fidelity: 'reference' } }],
    nodes: [
      { name: 'root', children: [1] },
      {
        name: 'head',
        mesh: 0,
        extensions: { MSFT_lod: { ids: [2] } },
        extras: { MSFT_screencoverage: [0.5, 0] },
      },
      { name: 'lod1' },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _MODEL_VERTEX: 1 },
            ...(withIndices ? { indices: 2 } : {}),
            mode: 4,
          },
        ],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 6, type: 'VEC3' },
      {
        bufferView: 1,
        componentType: options.modelVertexType === 'ushort' ? 5123 : 5126,
        count: 6,
        type: 'SCALAR',
      },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
  };
  return buildGlb(json, views, options.json);
}
