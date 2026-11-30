import { unzlibSync, zlibSync } from 'fflate';

/**
 * Minimal, exact PNG codec for the AR packs' structure id map (`ids.png`, one 8-bit channel whose value is the
 * structure index). Decoding it ourselves guarantees the values reach the GPU untouched (no colour management,
 * gamma or premultiplication, which a browser image decoder may apply). Supports 8-bit, non-interlaced greyscale,
 * grey+alpha, RGB and RGBA; the first channel is returned. The encoder writes greyscale or RGBA (tests and the
 * development diagnostic pack).
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class PngError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PngError';
  }
}

export interface DecodedChannel {
  readonly width: number;
  readonly height: number;
  /** The first channel, row-major, top row first. */
  readonly data: Uint8Array;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
/** Refuses images that would not fit a texture or would exhaust memory. */
export const MAX_PNG_SIDE = 8192;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePngFirstChannel(bytes: Uint8Array): DecodedChannel {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b)) throw new PngError('not a PNG file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  let sawEnd = false;
  while (pos + 8 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(
      bytes[pos + 4] ?? 0,
      bytes[pos + 5] ?? 0,
      bytes[pos + 6] ?? 0,
      bytes[pos + 7] ?? 0,
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new PngError('truncated chunk');
    if (crc32(bytes, pos + 4, dataEnd) !== view.getUint32(dataEnd)) throw new PngError(`bad CRC in ${type}`);
    if (type === 'IHDR') {
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      const depth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9] ?? -1;
      const interlace = bytes[dataStart + 12];
      if (depth !== 8) throw new PngError('only 8-bit PNG is supported');
      if (interlace !== 0) throw new PngError('interlaced PNG is not supported');
      channels = CHANNELS[colorType] ?? 0;
      if (channels === 0) throw new PngError('unsupported PNG colour type');
      if (width === 0 || height === 0 || width > MAX_PNG_SIDE || height > MAX_PNG_SIDE)
        throw new PngError('bad size');
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      sawEnd = true;
      break;
    }
    pos = dataEnd + 4;
  }
  if (!sawEnd || channels === 0 || idat.length === 0) throw new PngError('incomplete PNG');
  const total = idat.reduce((s, c) => s + c.length, 0);
  const compressed = new Uint8Array(total);
  let o = 0;
  for (const c of idat) {
    compressed.set(c, o);
    o += c.length;
  }
  const stride = width * channels;
  const expected = (stride + 1) * height;
  let raw: Uint8Array;
  try {
    raw = unzlibSync(compressed, { out: new Uint8Array(expected) });
  } catch {
    throw new PngError('corrupt image data');
  }
  if (raw.length !== expected) throw new PngError('image data has the wrong size');
  const out = new Uint8Array(width * height);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x++) {
      const v = raw[rowStart + 1 + x] ?? 0;
      const left = x >= channels ? (cur[x - channels] ?? 0) : 0;
      const up = prev[x] ?? 0;
      const upLeft = x >= channels ? (prev[x - channels] ?? 0) : 0;
      let r: number;
      switch (filter) {
        case 0:
          r = v;
          break;
        case 1:
          r = v + left;
          break;
        case 2:
          r = v + up;
          break;
        case 3:
          r = v + ((left + up) >> 1);
          break;
        case 4:
          r = v + paeth(left, up, upLeft);
          break;
        default:
          throw new PngError('bad row filter');
      }
      cur[x] = r & 0xff;
    }
    for (let x = 0; x < width; x++) out[y * width + x] = cur[x * channels] ?? 0;
    const t = prev;
    prev = cur;
    cur = t;
  }
  return { width, height, data: out };
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** Encodes 8-bit greyscale (channels 1) or RGBA (channels 4) pixels, filter 0. */
export function encodePng(width: number, height: number, channels: 1 | 4, pixels: Uint8Array): Uint8Array {
  if (pixels.length !== width * height * channels) throw new PngError('pixel buffer has the wrong size');
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : 6;
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const parts = [
    new Uint8Array(SIGNATURE),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
