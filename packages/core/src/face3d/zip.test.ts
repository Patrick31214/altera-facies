import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { verifyArPack } from './ar-pack';
import { crc32, writeZip, ZipError, ZipReader } from './zip';

const enc = (s: string) => new TextEncoder().encode(s);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const KTX2 = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

/** A one-entry deflated archive with chosen header fields (to build hostile archives). */
function deflated(name: string, data: Uint8Array, opts: { flags?: number; method?: number; declaredSize?: number; crc?: number } = {}): Uint8Array {
  const zipped = opts.method === 0 ? data : deflateRawSync(data);
  const nameB = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(opts.method ?? 8, 8);
  local.writeUInt16LE(nameB.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(opts.flags ?? 0, 8);
  cd.writeUInt16LE(opts.method ?? 8, 10);
  cd.writeUInt32LE(opts.crc ?? crc32(data), 16);
  cd.writeUInt32LE(zipped.length, 20);
  cd.writeUInt32LE(opts.declaredSize ?? data.length, 24);
  cd.writeUInt16LE(nameB.length, 28);
  const body = Buffer.concat([local, nameB, Buffer.from(zipped)]);
  const cdBuf = Buffer.concat([cd, nameB]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(body.length, 16);
  return new Uint8Array(Buffer.concat([body, cdBuf, end]));
}

describe('zip reader', () => {
  it('round-trips stored and deflated entries and checks CRCs', () => {
    const z = new ZipReader(writeZip([{ name: 'a/b.txt', data: enc('olá') }, { name: 'c.bin', data: new Uint8Array([0, 255]) }]));
    expect(z.names()).toEqual(['a/b.txt', 'c.bin']);
    expect(new TextDecoder().decode(z.read('a/b.txt'))).toBe('olá');
    const d = new ZipReader(deflated('x.txt', enc('x'.repeat(500))));
    expect(d.read('x.txt').byteLength).toBe(500);
    expect(() => d.read('nope')).toThrow(/missing entry/);
  });

  it('refuses archives that are not safe to open', () => {
    expect(() => new ZipReader(enc('not a zip at all, definitely not'))).toThrow(ZipError);
    expect(() => new ZipReader(deflated('../evil.txt', enc('x')))).toThrow(/unsafe entry name/);
    expect(() => new ZipReader(deflated('a/./b', enc('x')))).toThrow(/unsafe entry name/);
    expect(() => new ZipReader(deflated('secret.txt', enc('x'), { flags: 1 }))).toThrow(/encrypted/);
    expect(() => new ZipReader(deflated('x.txt', enc('x'), { method: 12 }))).toThrow(/unsupported compression/);
    expect(() => new ZipReader(deflated('bomb.bin', new Uint8Array(400_000)))).toThrow(/compression ratio/);
    expect(() => new ZipReader(deflated('x.txt', enc('abc')), { maxEntries: 64, maxEntryBytes: 2, maxTotalBytes: 10 })).toThrow(/entry too large/);
    expect(() => new ZipReader(writeZip([{ name: 'a', data: enc('aaa') }, { name: 'b', data: enc('bbb') }]), { maxEntries: 64, maxEntryBytes: 10, maxTotalBytes: 5 })).toThrow(/beyond the limit/);
    expect(() => new ZipReader(writeZip([{ name: 'a', data: enc('a') }, { name: 'b', data: enc('b') }]), { maxEntries: 1, maxEntryBytes: 10, maxTotalBytes: 10 })).toThrow(/too many entries/);
    expect(() => new ZipReader(writeZip([{ name: 'a', data: enc('a') }, { name: 'a', data: enc('b') }]))).toThrow(/duplicate entry/);
    expect(() => new ZipReader(deflated('x.txt', enc('abc'), { crc: 1 })).read('x.txt')).toThrow(/crc mismatch/);
    expect(() => new ZipReader(deflated('x.txt', enc('abc'), { method: 0, declaredSize: 5 })).read('x.txt')).toThrow(/size mismatch/);
  });
});

describe('AR layer pack verification', () => {
  const manifest = (over: Record<string, unknown> = {}) => ({ layerId: 'muscles', version: '1.0.0', uvLayout: 'arkit_face_v1', texture: 'texture.png', textureSHA256: sha(PNG), licence: 'Vendor', ...over });
  const pack = (m: Record<string, unknown>, files: Record<string, Uint8Array> = { 'texture.png': PNG }) =>
    writeZip([{ name: 'pack.json', data: enc(JSON.stringify(m)) }, ...Object.entries(files).map(([name, data]) => ({ name, data }))]);

  it('accepts a valid pack, with an optional id map, in PNG or KTX2', () => {
    expect(verifyArPack(pack(manifest()), { layerId: 'muscles', uvLayout: 'arkit_face_v1' })).toMatchObject({ ok: true, layerId: 'muscles', uvLayout: 'arkit_face_v1', licence: 'Vendor' });
    const withIds = verifyArPack(pack(manifest({ idMap: 'ids.png', idMapSHA256: sha(PNG) }), { 'texture.png': PNG, 'ids.png': PNG }));
    expect(withIds.files.map((f) => f.path)).toEqual(['texture.png', 'ids.png']);
    expect(verifyArPack(pack(manifest({ texture: 't.ktx2', textureSHA256: sha(KTX2) }), { 't.ktx2': KTX2 })).ok).toBe(true);
  });

  it('reports every problem with a stable code', () => {
    const codes = (zip: Uint8Array, expected = {}) => verifyArPack(zip, expected).problems.map((p) => p.code).sort();
    expect(codes(enc('garbage'))).toEqual(['zip_invalid']);
    expect(codes(writeZip([{ name: 'texture.png', data: PNG }]))).toEqual(['manifest_missing']);
    expect(codes(pack({}), {})).toEqual(['layer_unknown', 'licence_missing', 'texture_missing', 'uv_layout_unknown', 'version_missing']);
    expect(codes(pack(manifest()), { layerId: 'veins', uvLayout: 'mediapipe_face_v1' })).toEqual(['layer_mismatch', 'uv_layout_mismatch']);
    expect(codes(pack(manifest({ texture: '../t.png' })))).toEqual(['path_unsafe']);
    expect(codes(pack(manifest({ texture: 'other.png' })))).toEqual(['file_missing']);
    expect(codes(pack(manifest({ textureSHA256: '0'.repeat(64) })))).toEqual(['checksum_mismatch']);
    expect(codes(pack(manifest({ textureSHA256: sha(enc('xyz')) }), { 'texture.png': enc('xyz') }))).toEqual(['texture_format']);
    const corrupt = writeZip([{ name: 'pack.json', data: enc(JSON.stringify(manifest())) }, { name: 'texture.png', data: PNG }]);
    const crcAt = corrupt.length - 22 - 46 - 'texture.png'.length + 16; // the texture's CRC in the central directory
    corrupt[crcAt] = (corrupt[crcAt] ?? 0) ^ 0xff;
    expect(codes(corrupt)).toEqual(['file_corrupt']);
  });
});
