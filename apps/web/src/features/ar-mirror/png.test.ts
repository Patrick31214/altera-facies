import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { crc32, decodePngFirstChannel, encodePng, PngError } from './png';

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

function png(width: number, height: number, colorType: number, raw: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibSync(raw)),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('png', () => {
  it('crc32 of "IEND" is the standard value', () => {
    expect(crc32(new TextEncoder().encode('IEND'))).toBe(0xae426082);
  });

  it('round-trips an 8-bit greyscale id map exactly', () => {
    const w = 37;
    const h = 11;
    const data = new Uint8Array(w * h).map((_, i) => (i * 7) % 256);
    const out = decodePngFirstChannel(encodePng(w, h, 1, data));
    expect(out.width).toBe(w);
    expect(out.height).toBe(h);
    expect(out.data).toEqual(data);
  });

  it('returns the first channel of RGBA images', () => {
    const rgba = new Uint8Array(4 * 4 * 4).map((_, i) => (i % 4 === 0 ? i / 4 : 255));
    const out = decodePngFirstChannel(encodePng(4, 4, 4, rgba));
    expect(Array.from(out.data)).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });

  it('undoes every row filter (sub, up, average, paeth) on greyscale and RGB', () => {
    // Greyscale 4×5 rows, one filter per row: none, sub, up, average, paeth.
    const w = 4;
    const target = [
      [10, 20, 30, 40],
      [12, 22, 32, 42],
      [100, 90, 80, 70],
      [5, 250, 5, 250],
      [33, 66, 99, 132],
    ];
    const raw: number[] = [];
    const prior = new Array<number>(w).fill(0);
    target.forEach((row, y) => {
      const filter = y;
      raw.push(filter);
      row.forEach((x, i) => {
        const left = i > 0 ? row[i - 1]! : 0;
        const up = prior[i]!;
        const upLeft = i > 0 ? prior[i - 1]! : 0;
        let pred = 0;
        if (filter === 1) pred = left;
        if (filter === 2) pred = up;
        if (filter === 3) pred = (left + up) >> 1;
        if (filter === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        raw.push((x - pred + 256) & 0xff);
      });
      row.forEach((x, i) => (prior[i] = x));
    });
    const out = decodePngFirstChannel(png(w, target.length, 0, new Uint8Array(raw)));
    expect(Array.from(out.data)).toEqual(target.flat());

    // RGB with the sub filter uses the pixel 3 bytes back.
    const rgbRaw = new Uint8Array([1, 10, 1, 1, 5, 2, 2, 2]);
    expect(Array.from(decodePngFirstChannel(png(2, 1, 2, rgbRaw)).data)).toEqual([10, 15]);
  });

  it('rejects corrupt, truncated, interlaced or unsupported files', () => {
    const good = encodePng(2, 2, 1, new Uint8Array([1, 2, 3, 4]));
    const badCrc = good.slice();
    badCrc[20] = (badCrc[20] ?? 0) ^ 0xff; // inside IHDR
    expect(() => decodePngFirstChannel(badCrc)).toThrow(PngError);
    expect(() => decodePngFirstChannel(good.slice(0, good.length - 20))).toThrow(PngError);
    expect(() => decodePngFirstChannel(new Uint8Array([1, 2, 3]))).toThrow('not a PNG file');
    expect(() => decodePngFirstChannel(png(2, 2, 3, new Uint8Array(6)))).toThrow(
      'unsupported PNG colour type',
    );
  });
});
