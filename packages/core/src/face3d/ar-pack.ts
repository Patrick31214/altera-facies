import { createHash } from 'node:crypto';
import { ZipError, ZipReader } from './zip';

/**
 * AR layer texture packs (one anatomy layer drawn on a live face mesh):
 * - `mediapipe_face_v1`: the MediaPipe canonical-face UV layout, baked by the face engine from the installed
 *   anatomy pack, used by the web AR mirror;
 * - `arkit_face_v1`: ARKit's face-geometry UV layout, used by the iOS AR mirror (apps/ios AnatomyPackStore),
 *   supplied by the vendor or an operator (the server cannot bake it: ARKit's UV layout exists on devices only).
 *
 * pack.json = {"layerId", "version", "uvLayout", "texture", "textureSHA256", "licence", and optionally
 * "structures": [{"id","label","index"}], "idMap", "idMapSHA256"}.
 */
export const AR_UV_LAYOUTS = ['mediapipe_face_v1', 'arkit_face_v1'] as const;
export type ArUvLayout = (typeof AR_UV_LAYOUTS)[number];
export const AR_PLATFORM_LAYOUT: Record<'ios_arkit_face' | 'web_mediapipe_face', ArUvLayout> = {
  ios_arkit_face: 'arkit_face_v1',
  web_mediapipe_face: 'mediapipe_face_v1',
};
const AR_LAYERS = ['fat', 'smas_ligaments', 'muscles', 'arteries', 'veins', 'nerves', 'bone', 'risk_zones'];

export interface ArPackReport {
  readonly ok: boolean;
  readonly layerId: string | null;
  readonly version: string | null;
  readonly uvLayout: string | null;
  readonly licence: string | null;
  readonly files: { path: string; sha256: string; size: number; ok: boolean }[];
  readonly problems: { code: string; message: string }[];
}

const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isKtx2 = (b: Uint8Array) => b.length > 12 && b[0] === 0xab && b[1] === 0x4b && b[2] === 0x54 && b[3] === 0x58 && b[4] === 0x20 && b[5] === 0x32;

export function verifyArPack(zip: Uint8Array, expected: { layerId?: string; uvLayout?: ArUvLayout } = {}): ArPackReport {
  const problems: { code: string; message: string }[] = [];
  const files: { path: string; sha256: string; size: number; ok: boolean }[] = [];
  let reader: ZipReader;
  try {
    reader = new ZipReader(zip);
  } catch (error) {
    return { ok: false, layerId: null, version: null, uvLayout: null, licence: null, files, problems: [{ code: 'zip_invalid', message: error instanceof ZipError ? error.reason : String(error) }] };
  }
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(new TextDecoder().decode(reader.read('pack.json'))) as Record<string, unknown>;
  } catch {
    return { ok: false, layerId: null, version: null, uvLayout: null, licence: null, files, problems: [{ code: 'manifest_missing', message: 'pack.json is missing or is not JSON' }] };
  }
  const str = (k: string) => (typeof manifest[k] === 'string' ? (manifest[k]) : null);
  const layerId = str('layerId');
  const uvLayout = str('uvLayout');
  const licence = str('licence');
  if (!layerId || !AR_LAYERS.includes(layerId)) problems.push({ code: 'layer_unknown', message: `layerId must be one of ${AR_LAYERS.join(', ')}` });
  if (expected.layerId && layerId !== expected.layerId) problems.push({ code: 'layer_mismatch', message: `expected layer ${expected.layerId}` });
  if (!uvLayout || !(AR_UV_LAYOUTS as readonly string[]).includes(uvLayout)) problems.push({ code: 'uv_layout_unknown', message: `uvLayout must be one of ${AR_UV_LAYOUTS.join(', ')}` });
  if (expected.uvLayout && uvLayout !== expected.uvLayout) problems.push({ code: 'uv_layout_mismatch', message: `expected ${expected.uvLayout}` });
  if (!str('version')) problems.push({ code: 'version_missing', message: 'version is required' });
  if (!licence) problems.push({ code: 'licence_missing', message: 'licence (attribution) is required' });
  const check = (fileKey: string, shaKey: string, required: boolean) => {
    const path = str(fileKey);
    if (!path) {
      if (required) problems.push({ code: `${fileKey}_missing`, message: `${fileKey} is required` });
      return;
    }
    if (path.includes('/') || path.includes('..')) {
      problems.push({ code: 'path_unsafe', message: `${fileKey} must be a plain file name` });
      return;
    }
    if (!reader.has(path)) {
      problems.push({ code: 'file_missing', message: `${path} is not in the archive` });
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = reader.read(path);
    } catch (error) {
      problems.push({ code: 'file_corrupt', message: error instanceof ZipError ? error.reason : String(error) });
      return;
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    const ok = sha === str(shaKey)?.toLowerCase();
    if (!ok) problems.push({ code: 'checksum_mismatch', message: `${path}: SHA-256 differs from ${shaKey}` });
    if (!isPng(bytes) && !isKtx2(bytes)) problems.push({ code: 'texture_format', message: `${path} must be PNG or KTX2` });
    files.push({ path, sha256: sha, size: bytes.byteLength, ok });
  };
  check('texture', 'textureSHA256', true);
  check('idMap', 'idMapSHA256', false);
  return { ok: problems.length === 0, layerId, version: str('version'), uvLayout, licence, files, problems };
}
