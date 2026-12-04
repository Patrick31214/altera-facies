import { inflateRawSync } from 'node:zlib';

/**
 * Build 5B · server-side validation of the iPhone/iPad scan package (contracts.md §5, `.afscan` v1).
 *
 * The app validates the package before it uploads it; the API checks it again before it queues the (paid) 3D
 * processing, so a damaged or foreign package never reaches the face engine and never costs anything. The reader is
 * strict and bounded: central directory only, stored and deflated entries, no encryption, no ZIP64, safe names, no
 * duplicates, every entry inflated with a hard output limit equal to its declared size, CRC-32 checked.
 */

export const AFSCAN_MAX_BYTES = 150 * 1024 * 1024;
export const AFSCAN_MAX_FRAMES = 60;
export const ARKIT_FACE_VERTICES = 1220;
export const ARKIT_BLEND_SHAPES = 52;

export type AfscanProblemCode =
  | 'too_large'
  | 'not_zip'
  | 'zip_unsupported'
  | 'path_unsafe'
  | 'duplicate_entry'
  | 'crc_mismatch'
  | 'manifest_missing'
  | 'manifest_invalid'
  | 'format_unsupported'
  | 'frames_count'
  | 'frame_invalid'
  | 'file_missing'
  | 'compression_method'
  | 'image_format'
  | 'face_invalid'
  | 'depth_size'
  | 'unexpected_entry';

export interface AfscanProblem {
  readonly code: AfscanProblemCode;
  /** The entry or JSON path the problem is about. */
  readonly at: string;
}

export interface AfscanSummary {
  readonly ok: boolean;
  readonly mode: 'truedepth' | 'photos' | null;
  readonly frames: number;
  readonly problems: readonly AfscanProblem[];
}

interface Entry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
}

class AfscanError extends Error {
  constructor(
    readonly code: AfscanProblemCode,
    readonly at: string,
  ) {
    super(`${code} at ${at}`);
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (CRC_TABLE[(c ^ data[i]!) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const SAFE_NAME = /^(manifest\.json|frames\/[A-Za-z0-9_.-]{1,64})$/;

class Reader {
  readonly entries = new Map<string, Entry>();
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const eocd = this.findEocd();
    const count = this.view.getUint16(eocd + 10, true);
    const cdSize = this.view.getUint32(eocd + 12, true);
    const cdOffset = this.view.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new AfscanError('zip_unsupported', 'zip64');
    // manifest + 3 files per frame.
    if (count > 1 + AFSCAN_MAX_FRAMES * 3) throw new AfscanError('frames_count', 'entries');
    if (cdOffset + cdSize > data.byteLength) throw new AfscanError('not_zip', 'central_directory');
    let p = cdOffset;
    for (let i = 0; i < count; i++) {
      if (p + 46 > data.byteLength || this.view.getUint32(p, true) !== 0x02014b50)
        throw new AfscanError('not_zip', 'central_directory');
      const flags = this.view.getUint16(p + 8, true);
      const method = this.view.getUint16(p + 10, true);
      const crc = this.view.getUint32(p + 16, true);
      const compressedSize = this.view.getUint32(p + 20, true);
      const size = this.view.getUint32(p + 24, true);
      const nameLen = this.view.getUint16(p + 28, true);
      const extraLen = this.view.getUint16(p + 30, true);
      const commentLen = this.view.getUint16(p + 32, true);
      const localOffset = this.view.getUint32(p + 42, true);
      let name: string;
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(p + 46, p + 46 + nameLen));
      } catch {
        throw new AfscanError('path_unsafe', `#${i}`);
      }
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith('/')) continue; // directory entries carry nothing
      if (!SAFE_NAME.test(name) || name.includes('..')) throw new AfscanError('path_unsafe', name);
      if (flags & 0x1) throw new AfscanError('zip_unsupported', name); // encrypted
      if (method !== 0 && method !== 8) throw new AfscanError('compression_method', name);
      if (this.entries.has(name)) throw new AfscanError('duplicate_entry', name);
      if (size > AFSCAN_MAX_BYTES) throw new AfscanError('too_large', name);
      this.entries.set(name, { name, method, flags, crc, compressedSize, size, localOffset });
    }
  }

  private findEocd(): number {
    const min = Math.max(0, this.data.byteLength - 22 - 0xffff);
    for (let p = this.data.byteLength - 22; p >= min; p--) {
      if (this.view.getUint32(p, true) === 0x06054b50) return p;
    }
    throw new AfscanError('not_zip', 'end_of_central_directory');
  }

  read(name: string): Uint8Array {
    const e = this.entries.get(name);
    if (!e) throw new AfscanError('file_missing', name);
    const h = e.localOffset;
    if (h + 30 > this.data.byteLength || this.view.getUint32(h, true) !== 0x04034b50)
      throw new AfscanError('not_zip', name);
    const start = h + 30 + this.view.getUint16(h + 26, true) + this.view.getUint16(h + 28, true);
    if (start + e.compressedSize > this.data.byteLength) throw new AfscanError('not_zip', name);
    const raw = this.data.subarray(start, start + e.compressedSize);
    let out: Uint8Array;
    if (e.method === 0) {
      if (e.compressedSize !== e.size) throw new AfscanError('not_zip', name);
      out = raw;
    } else {
      try {
        out = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) }));
      } catch {
        throw new AfscanError('not_zip', name);
      }
      if (out.byteLength !== e.size) throw new AfscanError('not_zip', name);
    }
    if (crc32(out) !== e.crc) throw new AfscanError('crc_mismatch', name);
    return out;
  }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNumArray = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(isNum);
const isPosInt = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) > 0 && (v as number) <= 16384;

function isJpeg(b: Uint8Array) {
  return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function isHeic(b: Uint8Array) {
  if (b.length < 12) return false;
  const box = String.fromCharCode(...b.subarray(4, 12));
  return (
    box === 'ftypheic' || box === 'ftypheix' || box === 'ftypmif1' || box === 'ftyphevc' || box === 'ftypheis'
  );
}

function parseJson(
  reader: Reader,
  name: string,
  problems: AfscanProblem[],
  code: AfscanProblemCode,
): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reader.read(name)));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AfscanError) {
      problems.push({ code: error.code, at: error.at });
      return null;
    }
  }
  problems.push({ code, at: name });
  return null;
}

/** Validates an `.afscan` package (contracts.md §5). Never throws: every problem is reported. */
export function validateAfscan(bytes: Uint8Array): AfscanSummary {
  const problems: AfscanProblem[] = [];
  const fail = (code: AfscanProblemCode, at: string): AfscanSummary => ({
    ok: false,
    mode: null,
    frames: 0,
    problems: [...problems, { code, at }],
  });
  if (bytes.byteLength > AFSCAN_MAX_BYTES) return fail('too_large', 'package');
  let reader: Reader;
  try {
    reader = new Reader(bytes);
  } catch (error) {
    if (error instanceof AfscanError) return fail(error.code, error.at);
    return fail('not_zip', 'package');
  }
  if (!reader.entries.has('manifest.json')) return fail('manifest_missing', 'manifest.json');
  const manifestEntry = reader.entries.get('manifest.json')!;
  if (manifestEntry.method !== 8) problems.push({ code: 'compression_method', at: 'manifest.json' });
  const manifest = parseJson(reader, 'manifest.json', problems, 'manifest_invalid');
  if (!manifest) return { ok: false, mode: null, frames: 0, problems };
  if (manifest.format !== 'afscan' || manifest.version !== 1)
    return fail('format_unsupported', 'manifest.format');
  const mode = manifest.mode === 'truedepth' || manifest.mode === 'photos' ? manifest.mode : null;
  if (!mode) problems.push({ code: 'manifest_invalid', at: 'manifest.mode' });
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt)))
    problems.push({ code: 'manifest_invalid', at: 'manifest.createdAt' });
  if (
    typeof manifest.subjectRef !== 'string' ||
    manifest.subjectRef.length === 0 ||
    manifest.subjectRef.length > 128
  )
    problems.push({ code: 'manifest_invalid', at: 'manifest.subjectRef' });
  const app = manifest.app as Record<string, unknown> | undefined;
  const device = manifest.device as Record<string, unknown> | undefined;
  if (!app || typeof app.version !== 'string')
    problems.push({ code: 'manifest_invalid', at: 'manifest.app' });
  if (!device || typeof device.model !== 'string' || typeof device.os !== 'string')
    problems.push({ code: 'manifest_invalid', at: 'manifest.device' });
  const check = manifest.expressionCheck as Record<string, unknown> | undefined;
  if (
    check !== undefined &&
    (typeof check !== 'object' ||
      check === null ||
      typeof check.neutral !== 'boolean' ||
      !isNum(check.maxBlendShape))
  ) {
    problems.push({ code: 'manifest_invalid', at: 'manifest.expressionCheck' });
  }
  const frames = Array.isArray(manifest.frames) ? (manifest.frames as unknown[]) : null;
  if (!frames)
    return {
      ok: false,
      mode,
      frames: 0,
      problems: [...problems, { code: 'manifest_invalid', at: 'manifest.frames' }],
    };
  const maxFrames = mode === 'photos' ? 3 : AFSCAN_MAX_FRAMES;
  if (frames.length < 1 || frames.length > maxFrames)
    problems.push({ code: 'frames_count', at: 'manifest.frames' });

  const referenced = new Set<string>(['manifest.json']);
  frames.slice(0, AFSCAN_MAX_FRAMES).forEach((raw, i) => {
    const at = `manifest.frames[${i}]`;
    const f = raw as Record<string, unknown> | null;
    if (
      !f ||
      typeof f !== 'object' ||
      f.index !== i ||
      !isNum(f.timestamp) ||
      !isNum(f.yawDeg) ||
      !isNum(f.pitchDeg) ||
      typeof f.color !== 'string' ||
      typeof f.face !== 'string'
    ) {
      problems.push({ code: 'frame_invalid', at });
      return;
    }
    const color = f.color;
    const faceName = f.face;
    const depthName = f.depth;
    if (mode === 'truedepth' && typeof depthName !== 'string')
      problems.push({ code: 'frame_invalid', at: `${at}.depth` });
    if (mode === 'photos' && depthName !== null && depthName !== undefined)
      problems.push({ code: 'frame_invalid', at: `${at}.depth` });
    for (const name of [color, faceName, ...(typeof depthName === 'string' ? [depthName] : [])]) {
      if (!reader.entries.has(name)) problems.push({ code: 'file_missing', at: name });
      referenced.add(name);
    }
    // Colour: stored (not deflated), JPEG or HEIC.
    const colorEntry = reader.entries.get(color);
    if (colorEntry) {
      if (colorEntry.method !== 0) problems.push({ code: 'compression_method', at: color });
      try {
        const head = reader.read(color);
        if (!isJpeg(head) && !isHeic(head)) problems.push({ code: 'image_format', at: color });
      } catch (error) {
        if (error instanceof AfscanError) problems.push({ code: error.code, at: error.at });
      }
    }
    // face.json: intrinsics, transforms, the ARKit face mesh and blend shapes.
    if (!reader.entries.has(faceName)) return;
    if (reader.entries.get(faceName)!.method !== 8)
      problems.push({ code: 'compression_method', at: faceName });
    const face = parseJson(reader, faceName, problems, 'face_invalid');
    if (!face) return;
    const bad = (field: string) => problems.push({ code: 'face_invalid', at: `${faceName}:${field}` });
    if (!isPosInt(face.imageWidth)) bad('imageWidth');
    if (!isPosInt(face.imageHeight)) bad('imageHeight');
    const arkit = mode === 'truedepth' || face.faceVertices !== undefined;
    if (
      (mode === 'truedepth' || face.cameraIntrinsics !== undefined) &&
      !isNumArray(face.cameraIntrinsics, 9)
    )
      bad('cameraIntrinsics');
    if (arkit) {
      if (!isNumArray(face.cameraTransform, 16)) bad('cameraTransform');
      if (!isNumArray(face.faceTransform, 16)) bad('faceTransform');
      const vertices = face.faceVertices;
      if (
        !Array.isArray(vertices) ||
        vertices.length !== ARKIT_FACE_VERTICES ||
        !vertices.every((v) => isNumArray(v, 3))
      )
        bad('faceVertices');
      const shapes = face.blendShapes as Record<string, unknown> | undefined;
      if (
        !shapes ||
        typeof shapes !== 'object' ||
        Object.keys(shapes).length !== ARKIT_BLEND_SHAPES ||
        !Object.values(shapes).every(isNum)
      )
        bad('blendShapes');
    }
    if (typeof depthName === 'string' && reader.entries.has(depthName)) {
      const w = face.depthWidth;
      const h = face.depthHeight;
      if (!isPosInt(w) || !isPosInt(h)) bad('depthWidth');
      else {
        if (!isNumArray(face.depthIntrinsics, 9)) bad('depthIntrinsics');
        const entry = reader.entries.get(depthName)!;
        if (entry.method !== 8) problems.push({ code: 'compression_method', at: depthName });
        if (entry.size !== w * h * 4) problems.push({ code: 'depth_size', at: depthName });
        else {
          try {
            reader.read(depthName);
          } catch (error) {
            if (error instanceof AfscanError) problems.push({ code: error.code, at: error.at });
          }
        }
      }
    }
  });
  for (const name of reader.entries.keys())
    if (!referenced.has(name)) problems.push({ code: 'unexpected_entry', at: name });
  return { ok: problems.length === 0, mode, frames: frames.length, problems: problems.slice(0, 50) };
}
