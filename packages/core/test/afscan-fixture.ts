import { deflateRawSync } from 'node:zlib';
import { crc32 } from 'node:zlib';

/**
 * Builds `.afscan` v1 packages (contracts.md §5) for tests: images stored, JSON and depth deflated, exactly as the
 * app's ScanPackageWriter writes them. `tweak` edits the manifest or a frame's face.json before zipping.
 */
export interface AfscanEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly deflate: boolean;
}

export function zipEntries(entries: readonly AfscanEntry[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const body = e.deflate ? deflateRawSync(e.data) : Buffer.from(e.data);
    const crc = crc32(e.data);
    const method = e.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(e.data.byteLength, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cdBuf, end]));
}

const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]);
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const json = (v: unknown) => new Uint8Array(Buffer.from(JSON.stringify(v)));

export interface AfscanOptions {
  readonly mode?: 'truedepth' | 'photos';
  readonly frames?: number;
  readonly depth?: { width: number; height: number };
  readonly manifest?: (m: Record<string, unknown>) => void;
  readonly face?: (f: Record<string, unknown>, index: number) => void;
  readonly entries?: (e: AfscanEntry[]) => void;
}

export function buildAfscan(opts: AfscanOptions = {}): Uint8Array {
  const mode = opts.mode ?? 'truedepth';
  const count = opts.frames ?? 3;
  const dw = opts.depth?.width ?? 4;
  const dh = opts.depth?.height ?? 3;
  const entries: AfscanEntry[] = [];
  const frames: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const n = String(i).padStart(4, '0');
    const color = `frames/${n}_color.jpg`;
    const faceName = `frames/${n}_face.json`;
    const depthName = mode === 'truedepth' ? `frames/${n}_depth.bin` : null;
    frames.push({
      index: i,
      timestamp: i * 0.2,
      yawDeg: -30 + i * 30,
      pitchDeg: 0,
      color,
      face: faceName,
      depth: depthName,
    });
    const face: Record<string, unknown> = { imageWidth: 640, imageHeight: 480 };
    if (mode === 'truedepth') {
      Object.assign(face, {
        cameraIntrinsics: [500, 0, 320, 0, 500, 240, 0, 0, 1],
        cameraTransform: identity,
        faceTransform: identity,
        faceVertices: Array.from({ length: 1220 }, (_, v) => [v * 0.0001, 0, -0.4]),
        blendShapes: Object.fromEntries(Array.from({ length: 52 }, (_, b) => [`shape${b}`, 0.01])),
        depthWidth: dw,
        depthHeight: dh,
        depthIntrinsics: [100, 0, 2, 0, 100, 1.5, 0, 0, 1],
      });
    }
    opts.face?.(face, i);
    entries.push(
      { name: color, data: JPEG, deflate: false },
      { name: faceName, data: json(face), deflate: true },
    );
    if (depthName) {
      const depth = new Float32Array(dw * dh).fill(0.4);
      depth[0] = Number.NaN;
      entries.push({ name: depthName, data: new Uint8Array(depth.buffer), deflate: true });
    }
  }
  const manifest: Record<string, unknown> = {
    format: 'afscan',
    version: 1,
    mode,
    createdAt: '2026-12-04T12:00:00Z',
    subjectRef: 'subj_test_01',
    app: { version: '1.0.0', build: '1' },
    device: { model: 'iPhone17,1', os: 'iOS 26.1' },
    expressionCheck: { neutral: true, maxBlendShape: 0.12 },
    frames,
  };
  opts.manifest?.(manifest);
  entries.unshift({ name: 'manifest.json', data: json(manifest), deflate: true });
  opts.entries?.(entries);
  return zipEntries(entries);
}
