import { unzipSync } from 'fflate';
import { LAYER_IDS, type LayerId, type LocalizedLabel } from '@/features/face3d/model';
import { decodePngFirstChannel, PngError, type DecodedChannel } from './png';

/**
 * AR layer packs (produced by the face engine from a licensed anatomy atlas): a ZIP with
 *
 *     pack.json   {"layerId", "version", "uvLayout": "mediapipe_face_v1", "texture": "texture.png",
 *                  "textureSHA256", "licence",
 *                  muscles only: "structures": [{"id", "label": {"pt-BR", "en", "es"}, "index"}],
 *                                "idMap": "ids.png", "idMapSHA256"}
 *     texture.png RGBA in the canonical-face UV layout
 *     ids.png     one 8-bit channel: the structure index of each texel (0 = none)
 *
 * Every file is verified against its SHA-256 before use, and a pack for another UV layout is refused: anatomy is
 * drawn only from a pack that is exactly what it claims to be.
 */
export const UV_LAYOUT = 'mediapipe_face_v1';
export const MAX_PACK_BYTES = 64 * 1024 * 1024;
export const MAX_FILE_BYTES = 48 * 1024 * 1024;

export type PackErrorCode =
  | 'download_failed'
  | 'too_large'
  | 'not_zip'
  | 'missing_file'
  | 'bad_manifest'
  | 'wrong_layer'
  | 'wrong_uv_layout'
  | 'checksum_mismatch'
  | 'bad_id_map'
  | 'bad_texture';

export class PackError extends Error {
  constructor(
    readonly code: PackErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PackError';
  }
}

export interface PackStructure {
  readonly id: string;
  readonly label: LocalizedLabel;
  /** 1–255: the value of its texels in ids.png. */
  readonly index: number;
}

export interface ParsedPack {
  readonly layerId: LayerId;
  readonly version: string;
  readonly licence: string;
  /** The verified texture.png bytes (decoded by the browser, without colour conversion). */
  readonly texturePng: Uint8Array;
  readonly idMap: DecodedChannel | null;
  readonly structures: readonly PackStructure[];
}

/** SHA-256 hex digest; WebCrypto in the browser, node:crypto's WebCrypto in tests. */
export type Digest = (data: Uint8Array) => Promise<string>;

export const webCryptoDigest: Digest = async (data) => {
  const buffer = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
};

const HEX64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,128}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(m: Record<string, unknown>, key: string): string {
  const v = m[key];
  if (typeof v !== 'string' || v.trim() === '') throw new PackError('bad_manifest', `${key} is missing`);
  return v;
}

function fileName(m: Record<string, unknown>, key: string): string {
  const v = str(m, key);
  if (!FILE_NAME.test(v)) throw new PackError('bad_manifest', `${key} is not a plain file name`);
  return v;
}

function sha(m: Record<string, unknown>, key: string): string {
  const v = str(m, key).toLowerCase();
  if (!HEX64.test(v)) throw new PackError('bad_manifest', `${key} is not a SHA-256`);
  return v;
}

function parseStructures(value: unknown): PackStructure[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new PackError('bad_manifest', 'structures are missing');
  const seenIds = new Set<string>();
  const seenIndices = new Set<number>();
  return value.map((s): PackStructure => {
    if (!isRecord(s)) throw new PackError('bad_manifest', 'bad structure');
    const id = str(s, 'id');
    const index = s.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > 255) {
      throw new PackError('bad_manifest', `structure ${id}: index must be 1–255`);
    }
    if (seenIds.has(id) || seenIndices.has(index))
      throw new PackError('bad_manifest', `structure ${id} is repeated`);
    seenIds.add(id);
    seenIndices.add(index);
    const label = s.label;
    if (!isRecord(label) || typeof label['pt-BR'] !== 'string') {
      throw new PackError('bad_manifest', `structure ${id}: label needs pt-BR`);
    }
    const out: { 'pt-BR': string; en?: string; es?: string } = { 'pt-BR': label['pt-BR'] };
    if (typeof label.en === 'string') out.en = label.en;
    if (typeof label.es === 'string') out.es = label.es;
    return { id, index, label: out };
  });
}

function unzip(bytes: Uint8Array, names: ReadonlySet<string>): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, {
      filter: (f) => {
        if (!names.has(f.name)) return false;
        if (f.originalSize > MAX_FILE_BYTES) throw new PackError('too_large', f.name);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PackError) throw error;
    throw new PackError('not_zip');
  }
}

/** Parses and verifies a pack. Throws PackError; never returns partially verified data. */
export async function parseArPack(
  bytes: Uint8Array,
  expectedLayer: LayerId,
  digest: Digest,
): Promise<ParsedPack> {
  if (bytes.length > MAX_PACK_BYTES) throw new PackError('too_large');
  const manifestBytes = unzip(bytes, new Set(['pack.json']))['pack.json'];
  if (!manifestBytes) throw new PackError('missing_file', 'pack.json');
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  } catch {
    throw new PackError('bad_manifest', 'pack.json is not JSON');
  }
  if (!isRecord(manifest)) throw new PackError('bad_manifest');
  const layerId = str(manifest, 'layerId');
  if (!(LAYER_IDS as readonly string[]).includes(layerId))
    throw new PackError('bad_manifest', 'unknown layerId');
  if (layerId !== expectedLayer) throw new PackError('wrong_layer', `${layerId} instead of ${expectedLayer}`);
  if (manifest.uvLayout !== UV_LAYOUT) throw new PackError('wrong_uv_layout', String(manifest.uvLayout));
  const version = str(manifest, 'version');
  const licence = str(manifest, 'licence');
  const textureName = fileName(manifest, 'texture');
  const textureSha = sha(manifest, 'textureSHA256');
  const isMuscles = layerId === 'muscles';
  const hasIdMap = manifest.idMap !== undefined || isMuscles;
  const idMapName = hasIdMap ? fileName(manifest, 'idMap') : null;
  const idMapSha = hasIdMap ? sha(manifest, 'idMapSHA256') : null;
  const structures =
    manifest.structures !== undefined || isMuscles ? parseStructures(manifest.structures) : [];

  const wanted = new Set([textureName, ...(idMapName ? [idMapName] : [])]);
  const files = unzip(bytes, wanted);
  const texturePng = files[textureName];
  if (!texturePng) throw new PackError('missing_file', textureName);
  if ((await digest(texturePng)) !== textureSha) throw new PackError('checksum_mismatch', textureName);
  let idMap: DecodedChannel | null = null;
  if (idMapName && idMapSha) {
    const idBytes = files[idMapName];
    if (!idBytes) throw new PackError('missing_file', idMapName);
    if ((await digest(idBytes)) !== idMapSha) throw new PackError('checksum_mismatch', idMapName);
    try {
      idMap = decodePngFirstChannel(idBytes);
    } catch (error) {
      throw new PackError('bad_id_map', error instanceof PngError ? error.message : undefined);
    }
  }
  return { layerId: expectedLayer, version, licence, texturePng, idMap, structures };
}

/** A pack ready for the GPU: the verified data plus the decoded texture. */
export interface LoadedPack extends ParsedPack {
  readonly texture: ImageBitmap;
}

/** Downloads, verifies and decodes a pack (browser). */
export async function loadArPack(
  url: string,
  expectedLayer: LayerId,
  signal?: AbortSignal,
): Promise<LoadedPack> {
  let bytes: Uint8Array;
  try {
    const res = await fetch(url, { signal, credentials: 'same-origin' });
    if (!res.ok) throw new PackError('download_failed', `HTTP ${res.status}`);
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > MAX_PACK_BYTES) throw new PackError('too_large');
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (error) {
    if (error instanceof PackError || (error instanceof DOMException && error.name === 'AbortError'))
      throw error;
    throw new PackError('download_failed');
  }
  const parsed = await parseArPack(bytes, expectedLayer, webCryptoDigest);
  let texture: ImageBitmap;
  try {
    texture = await createImageBitmap(
      new Blob([parsed.texturePng as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
      {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
        imageOrientation: 'none',
      },
    );
  } catch {
    throw new PackError('bad_texture');
  }
  return { ...parsed, texture };
}
