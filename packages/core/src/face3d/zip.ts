import { inflateRawSync } from 'node:zlib';

/**
 * A strict, bounded ZIP reader (central directory; stored and deflated entries) for licensed AR layer packs.
 * Refuses encrypted entries, ZIP64, unsafe names, duplicates and anything larger than the limits (zip bombs).
 */
export interface ZipLimits {
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
}

/** Expansion ratio above which a deflated entry is treated as a zip bomb (textures barely compress; JSON ≈ 10:1). */
const MAX_RATIO = 100;

export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 64, maxEntryBytes: 128 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 };

export class ZipError extends Error {
  constructor(readonly reason: string) {
    super(`invalid zip: ${reason}`);
    this.name = 'ZipError';
  }
}

interface Entry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
  readonly crc: number;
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

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (CRC_TABLE[(c ^ data[i]!) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class ZipReader {
  private readonly entries = new Map<string, Entry>();
  private readonly view: DataView;

  constructor(
    private readonly data: Uint8Array,
    limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const eocd = this.findEndOfCentralDirectory();
    const count = this.view.getUint16(eocd + 10, true);
    const cdSize = this.view.getUint32(eocd + 12, true);
    const cdOffset = this.view.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError('zip64 is not supported');
    if (count > limits.maxEntries) throw new ZipError('too many entries');
    if (cdOffset + cdSize > data.byteLength) throw new ZipError('central directory out of range');
    let p = cdOffset;
    let total = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > data.byteLength || this.view.getUint32(p, true) !== 0x02014b50) throw new ZipError('bad central directory entry');
      const flags = this.view.getUint16(p + 8, true);
      const method = this.view.getUint16(p + 10, true);
      const crc = this.view.getUint32(p + 16, true);
      const compressedSize = this.view.getUint32(p + 20, true);
      const size = this.view.getUint32(p + 24, true);
      const nameLen = this.view.getUint16(p + 28, true);
      const extraLen = this.view.getUint16(p + 30, true);
      const commentLen = this.view.getUint16(p + 32, true);
      const localOffset = this.view.getUint32(p + 42, true);
      const name = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (flags & 0x1) throw new ZipError('encrypted entries are not allowed');
      if (method !== 0 && method !== 8) throw new ZipError(`unsupported compression ${method}`);
      if (name.endsWith('/')) continue;
      if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) || name.split('/').some((s) => s === '..' || s === '.')) {
        throw new ZipError(`unsafe entry name ${JSON.stringify(name)}`);
      }
      if (this.entries.has(name)) throw new ZipError(`duplicate entry ${name}`);
      if (size > limits.maxEntryBytes) throw new ZipError(`entry too large: ${name}`);
      total += size;
      if (total > limits.maxTotalBytes) throw new ZipError('archive expands beyond the limit');
      if (method === 8 && compressedSize > 0 && size / compressedSize > MAX_RATIO) throw new ZipError(`suspicious compression ratio: ${name}`);
      this.entries.set(name, { name, method, compressedSize, size, localOffset, crc });
    }
  }

  private findEndOfCentralDirectory(): number {
    const min = Math.max(0, this.data.byteLength - 22 - 0xffff);
    for (let i = this.data.byteLength - 22; i >= min; i--) {
      if (this.view.getUint32(i, true) === 0x06054b50) return i;
    }
    throw new ZipError('not a zip archive');
  }

  names(): string[] {
    return [...this.entries.keys()].sort();
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  read(name: string): Uint8Array {
    const e = this.entries.get(name);
    if (!e) throw new ZipError(`missing entry ${name}`);
    const p = e.localOffset;
    if (p + 30 > this.data.byteLength || this.view.getUint32(p, true) !== 0x04034b50) throw new ZipError(`bad local header for ${name}`);
    const start = p + 30 + this.view.getUint16(p + 26, true) + this.view.getUint16(p + 28, true);
    const raw = this.data.subarray(start, start + e.compressedSize);
    if (raw.byteLength !== e.compressedSize) throw new ZipError(`truncated entry ${name}`);
    const out = e.method === 0 ? raw : new Uint8Array(inflateRawSync(raw, { maxOutputLength: e.size }));
    if (out.byteLength !== e.size) throw new ZipError(`size mismatch for ${name}`);
    if (crc32(out) !== e.crc) throw new ZipError(`crc mismatch for ${name}`);
    return out;
  }
}

/** Writes a ZIP (stored entries): used by tests and by the export of a reconstruction's files. */
export function writeZip(files: readonly { name: string; data: Uint8Array }[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.byteLength, 18);
    local.writeUInt32LE(f.data.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, Buffer.from(f.data));
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(f.data.byteLength, 20);
    cd.writeUInt32LE(f.data.byteLength, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + f.data.byteLength;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cdBuf, end]));
}
