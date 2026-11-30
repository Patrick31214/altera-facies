import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { buildModelMesh } from './mesh';
import type { ModelMesh } from './types';

/**
 * A minimal, strict reader for the face engine's head files (glTF 2.0 binary). It reads only what the 3D
 * features need — the LOD0 geometry in model topology — and rejects anything it does not understand rather than
 * guessing. Geometry compressed with EXT_meshopt_compression is decoded with the official meshoptimizer decoder.
 */

export type GlbErrorCode =
  | 'not_glb'
  | 'unsupported_version'
  | 'truncated'
  | 'bad_chunk'
  | 'bad_json'
  | 'unsupported_extension'
  | 'missing_lod0'
  | 'bad_accessor'
  | 'bad_buffer_view'
  | 'unsupported_primitive'
  | 'unsupported_transform'
  | 'bad_model_vertex';

export class GlbError extends Error {
  readonly code: GlbErrorCode;
  constructor(code: GlbErrorCode, message: string) {
    super(message);
    this.name = 'GlbError';
    this.code = code;
  }
}

/** The parts of the glTF JSON this reader looks at. */
export interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
}
export interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: { EXT_meshopt_compression?: MeshoptView } & Record<string, unknown>;
}
interface MeshoptView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride: number;
  count: number;
  mode: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
  filter?: 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL' | 'COLOR';
}
export interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  mode?: number;
}
export interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: Record<string, unknown>;
  extras?: Record<string, unknown>;
}
export interface GltfJson {
  asset: { version: string; generator?: string; copyright?: string };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  scene?: number;
  scenes?: { nodes?: number[]; extras?: Record<string, unknown>; name?: string }[];
  nodes?: GltfNode[];
  meshes?: { name?: string; primitives: GltfPrimitive[]; extras?: Record<string, unknown> }[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: { byteLength: number; uri?: string; extensions?: Record<string, unknown> }[];
}

export interface GlbDocument {
  readonly json: GltfJson;
  /** The binary chunk (buffer 0), or null when the file has none. */
  readonly bin: Uint8Array | null;
}

const MAGIC_GLTF = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/** Extensions a head file may require: the reader understands the first, the others do not affect geometry. */
export const SUPPORTED_EXTENSIONS: readonly string[] = [
  'EXT_meshopt_compression',
  'EXT_texture_webp',
  'MSFT_lod',
];

function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
}

/** Splits a GLB container into its JSON and binary chunks (glTF 2.0 §4.4). */
export function parseGlb(data: ArrayBuffer | ArrayBufferView): GlbDocument {
  const bytes = toBytes(data);
  if (bytes.byteLength < 20) throw new GlbError('not_glb', 'file too short for a GLB header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MAGIC_GLTF) throw new GlbError('not_glb', 'missing glTF magic');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new GlbError('unsupported_version', `GLB version ${version} is not supported`);
  const total = view.getUint32(8, true);
  if (total > bytes.byteLength) throw new GlbError('truncated', 'declared length exceeds the data');
  let offset = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (offset < total) {
    if (offset + 8 > total) throw new GlbError('truncated', 'chunk header past the end');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > total) throw new GlbError('truncated', 'chunk past the end');
    const body = bytes.subarray(start, start + length);
    if (json === null) {
      if (type !== CHUNK_JSON) throw new GlbError('bad_chunk', 'the first chunk must be JSON');
      json = parseJson(body);
    } else if (type === CHUNK_BIN) {
      if (bin !== null) throw new GlbError('bad_chunk', 'more than one binary chunk');
      bin = body;
    }
    // Unknown chunk types are skipped, as the specification requires.
    offset = start + ((length + 3) & ~3);
  }
  if (json === null) throw new GlbError('bad_chunk', 'no JSON chunk');
  return { json, bin };
}

function parseJson(body: Uint8Array): GltfJson {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new GlbError('bad_json', 'the JSON chunk is not valid UTF-8 JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new GlbError('bad_json', 'the JSON chunk is not an object');
  }
  const json = value as GltfJson;
  if (typeof json.asset !== 'object' || json.asset === null || !String(json.asset.version).startsWith('2.')) {
    throw new GlbError('unsupported_version', 'asset.version must be 2.x');
  }
  return json;
}

const COMPONENT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** Reads accessors of one document, decoding each compressed buffer view once. */
export class AccessorReader {
  private readonly views = new Map<number, Uint8Array>();
  constructor(private readonly doc: GlbDocument) {}

  /**
   * The accessor's values as a flat array (count × components) without normalisation: a Uint32Array for unsigned
   * integer components, a Float32Array otherwise.
   */
  read(index: number): Float32Array | Uint32Array {
    const accessor = this.doc.json.accessors?.[index];
    if (!accessor) throw new GlbError('bad_accessor', `accessor ${index} does not exist`);
    if (accessor.sparse !== undefined)
      throw new GlbError('bad_accessor', 'sparse accessors are not supported');
    if (accessor.normalized) throw new GlbError('bad_accessor', 'normalised accessors are not supported');
    if (accessor.bufferView === undefined) throw new GlbError('bad_accessor', 'accessor without buffer view');
    const componentSize = COMPONENT_SIZE[accessor.componentType];
    const components = TYPE_SIZE[accessor.type];
    if (!componentSize || !components) {
      throw new GlbError('bad_accessor', `unsupported accessor ${accessor.componentType}/${accessor.type}`);
    }
    const count = accessor.count;
    if (!Number.isInteger(count) || count < 0) throw new GlbError('bad_accessor', 'invalid accessor count');
    const bufferView = this.doc.json.bufferViews?.[accessor.bufferView];
    if (!bufferView)
      throw new GlbError('bad_buffer_view', `buffer view ${accessor.bufferView} does not exist`);
    const data = this.view(accessor.bufferView, bufferView);
    const elementSize = componentSize * components;
    const stride = bufferView.byteStride ?? elementSize;
    const base = accessor.byteOffset ?? 0;
    if (stride < elementSize) throw new GlbError('bad_buffer_view', 'byte stride smaller than the element');
    if (count > 0 && base + (count - 1) * stride + elementSize > data.byteLength) {
      throw new GlbError('bad_accessor', `accessor ${index} reads past its buffer view`);
    }
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // Unsigned integers stay exact in a Uint32Array; signed and float components fit a Float32Array exactly.
    const unsigned =
      accessor.componentType === 5121 || accessor.componentType === 5123 || accessor.componentType === 5125;
    const out = unsigned ? new Uint32Array(count * components) : new Float32Array(count * components);
    for (let i = 0; i < count; i++) {
      const at = base + i * stride;
      for (let c = 0; c < components; c++) {
        out[i * components + c] = readComponent(dv, at + c * componentSize, accessor.componentType);
      }
    }
    return out;
  }

  private view(index: number, bufferView: GltfBufferView): Uint8Array {
    const cached = this.views.get(index);
    if (cached) return cached;
    const meshopt = bufferView.extensions?.EXT_meshopt_compression;
    let data: Uint8Array;
    if (meshopt) {
      const source = this.slice(meshopt.buffer, meshopt.byteOffset ?? 0, meshopt.byteLength);
      if (meshopt.count * meshopt.byteStride !== bufferView.byteLength) {
        throw new GlbError('bad_buffer_view', `compressed view ${index} does not match its declared length`);
      }
      data = new Uint8Array(bufferView.byteLength);
      try {
        MeshoptDecoder.decodeGltfBuffer(
          data,
          meshopt.count,
          meshopt.byteStride,
          source,
          meshopt.mode,
          meshopt.filter,
        );
      } catch (error) {
        throw new GlbError(
          'bad_buffer_view',
          `compressed view ${index} could not be decoded: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else {
      data = this.slice(bufferView.buffer, bufferView.byteOffset ?? 0, bufferView.byteLength);
    }
    this.views.set(index, data);
    return data;
  }

  /** Bytes of the GLB binary chunk; the reader never fetches external buffers. */
  private slice(buffer: number, offset: number, length: number): Uint8Array {
    const bin = this.doc.bin;
    if (buffer !== 0 || bin === null || this.doc.json.buffers?.[0]?.uri !== undefined) {
      throw new GlbError('bad_buffer_view', `buffer ${buffer} is not the embedded binary chunk`);
    }
    if (offset < 0 || length < 0 || offset + length > bin.byteLength) {
      throw new GlbError('bad_buffer_view', 'buffer view past the end of the binary chunk');
    }
    return bin.subarray(offset, offset + length);
  }
}

function readComponent(dv: DataView, at: number, componentType: number): number {
  switch (componentType) {
    case 5120:
      return dv.getInt8(at);
    case 5121:
      return dv.getUint8(at);
    case 5122:
      return dv.getInt16(at, true);
    case 5123:
      return dv.getUint16(at, true);
    case 5125:
      return dv.getUint32(at, true);
    default:
      return dv.getFloat32(at, true);
  }
}

export interface HeadGlb {
  /** LOD0 in model topology. */
  readonly mesh: ModelMesh;
  /** Model vertex index of every LOD0 glTF vertex (`_MODEL_VERTEX`). */
  readonly gltfToModel: Uint32Array;
  /** `scenes[scene].extras` (source, fidelity, model, accuracyMm, units…). */
  readonly sceneExtras: Readonly<Record<string, unknown>>;
  /** Levels of detail declared by MSFT_lod on the LOD0 node, LOD0 included. */
  readonly lodCount: number;
  /** MSFT_screencoverage thresholds when present. */
  readonly screenCoverage: readonly number[] | null;
}

export interface ReadHeadOptions {
  /** Rejects heads of another topology (FLAME 2023 Open: 5023). Without it the count is max(_MODEL_VERTEX) + 1. */
  readonly expectedVertexCount?: number;
}

/** The node that holds LOD0: the first scene node (depth first) whose mesh carries `_MODEL_VERTEX`. */
function findLod0(json: GltfJson): GltfNode {
  const scene = json.scenes?.[json.scene ?? 0];
  const stack = [...(scene?.nodes ?? [])].reverse();
  const seen = new Set<number>();
  while (stack.length > 0) {
    const index = stack.pop()!;
    if (seen.has(index)) continue;
    seen.add(index);
    const node = json.nodes?.[index];
    if (!node) throw new GlbError('missing_lod0', `node ${index} does not exist`);
    const mesh = node.mesh === undefined ? undefined : json.meshes?.[node.mesh];
    if (mesh?.primitives.some((p) => p.attributes._MODEL_VERTEX !== undefined)) return node;
    for (const child of [...(node.children ?? [])].reverse()) stack.push(child);
  }
  throw new GlbError('missing_lod0', 'no node carries a mesh with _MODEL_VERTEX');
}

function assertIdentity(node: GltfNode) {
  const identity =
    (node.matrix === undefined || node.matrix.every((v, i) => v === (i % 5 === 0 ? 1 : 0))) &&
    (node.translation === undefined || node.translation.every((v) => v === 0)) &&
    (node.rotation === undefined ||
      (node.rotation.slice(0, 3).every((v) => v === 0) && node.rotation[3] === 1)) &&
    (node.scale === undefined || node.scale.every((v) => v === 1));
  if (!identity) throw new GlbError('unsupported_transform', 'head nodes must not carry transforms');
}

/** Reads a head GLB written by the face engine and returns LOD0 in model topology. */
export async function readHeadGlb(
  data: ArrayBuffer | ArrayBufferView,
  options: ReadHeadOptions = {},
): Promise<HeadGlb> {
  const doc = parseGlb(data);
  const { json } = doc;
  for (const ext of json.extensionsRequired ?? []) {
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      throw new GlbError('unsupported_extension', `required extension ${ext} is not supported`);
    }
  }
  await MeshoptDecoder.ready;
  const node = findLod0(json);
  assertIdentity(node);
  const mesh = json.meshes![node.mesh!]!;
  if (mesh.primitives.length !== 1) {
    throw new GlbError('unsupported_primitive', 'the LOD0 mesh must have exactly one primitive');
  }
  const primitive = mesh.primitives[0]!;
  if (primitive.mode !== undefined && primitive.mode !== 4) {
    throw new GlbError('unsupported_primitive', 'only triangle lists are supported');
  }
  const reader = new AccessorReader(doc);
  const positionIndex = primitive.attributes.POSITION;
  if (positionIndex === undefined) throw new GlbError('bad_accessor', 'LOD0 has no POSITION');
  const positionAccessor = json.accessors?.[positionIndex];
  if (positionAccessor?.type !== 'VEC3' || positionAccessor.componentType !== 5126) {
    throw new GlbError('bad_accessor', 'POSITION must be a float VEC3');
  }
  const modelAccessor = json.accessors?.[primitive.attributes._MODEL_VERTEX!];
  if (modelAccessor?.type !== 'SCALAR') throw new GlbError('bad_accessor', '_MODEL_VERTEX must be a SCALAR');
  const positions = reader.read(positionIndex) as Float32Array;
  const rawModel = reader.read(primitive.attributes._MODEL_VERTEX!);
  if (rawModel.length * 3 !== positions.length) {
    throw new GlbError('bad_accessor', '_MODEL_VERTEX and POSITION counts differ');
  }
  const gltfToModel = new Uint32Array(rawModel.length);
  let max = -1;
  for (let i = 0; i < rawModel.length; i++) {
    const m = rawModel[i]!;
    if (!Number.isInteger(m) || m < 0) throw new GlbError('bad_model_vertex', `invalid model vertex ${m}`);
    gltfToModel[i] = m;
    if (m > max) max = m;
  }
  const vertexCount = options.expectedVertexCount ?? max + 1;
  if (max >= vertexCount) {
    throw new GlbError(
      'bad_model_vertex',
      `model vertex ${max} exceeds the expected ${vertexCount} vertices`,
    );
  }
  let indices: Uint32Array | null = null;
  if (primitive.indices !== undefined) {
    const indexAccessor = json.accessors?.[primitive.indices];
    if (indexAccessor?.type !== 'SCALAR' || indexAccessor.componentType === 5126) {
      throw new GlbError('bad_accessor', 'indices must be unsigned integer scalars');
    }
    indices = reader.read(primitive.indices) as Uint32Array;
  }
  let model: ModelMesh;
  try {
    model = buildModelMesh(positions, gltfToModel, indices, vertexCount);
  } catch (error) {
    throw new GlbError('bad_accessor', (error as Error).message);
  }
  const lod = node.extensions?.MSFT_lod as { ids?: number[] } | undefined;
  const coverage = node.extras?.MSFT_screencoverage;
  const scene = json.scenes?.[json.scene ?? 0];
  return {
    mesh: model,
    gltfToModel,
    sceneExtras: scene?.extras ?? {},
    lodCount: 1 + (lod?.ids?.length ?? 0),
    screenCoverage: Array.isArray(coverage) && coverage.every((v) => typeof v === 'number') ? coverage : null,
  };
}
