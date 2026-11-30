import { describe, expect, it } from 'vitest';
import {
  halfMeans,
  laplacianVariance,
  lightMetrics,
  lightVerdict,
  lumaHistogram,
  rgbaToLuma,
  SharpnessTracker,
  SHARPNESS_FLOOR,
} from './imageMetrics';

const N = 64;

function rgba(fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * N + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  return out;
}

function luma(fn: (x: number, y: number) => [number, number, number]) {
  return rgbaToLuma(rgba(fn), N * N, new Uint8Array(N * N));
}

function verdictOf(fn: (x: number, y: number) => [number, number, number]) {
  const l = luma(fn);
  return lightVerdict(lightMetrics(lumaHistogram(l, N * N, new Uint32Array(256))));
}

/** Skin-like texture with natural variation around a base level. */
const skin =
  (base: number) =>
  (x: number, y: number): [number, number, number] => {
    const v = base + ((x * 7 + y * 13) % 21) - 10;
    return [Math.min(255, v + 25), v, Math.max(0, v - 20)];
  };

describe('luma', () => {
  it('uses Rec. 709 weights', () => {
    const l = rgbaToLuma(
      new Uint8Array([255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255]),
      3,
      new Uint8Array(3),
    );
    expect(l[0]).toBe(255);
    expect(l[1]).toBe(53); // (255 × 54) >> 8
    expect(l[2]).toBe(182);
  });
});

describe('light check', () => {
  it('passes a well lit face', () => {
    expect(verdictOf(skin(140))).toBe('ok');
  });

  it('flags a dark face', () => {
    expect(verdictOf(skin(45))).toBe('too_dark');
  });

  it('flags an overexposed face (blown highlights)', () => {
    expect(verdictOf((x) => (x < 20 ? [255, 255, 255] : [200, 180, 160]))).toBe('too_bright');
    expect(verdictOf(skin(230))).toBe('too_bright');
  });

  it('flags crushed shadows even with a bright side', () => {
    expect(verdictOf((x) => (x < 24 ? [0, 0, 0] : [200, 170, 150]))).toBe('too_dark');
  });

  it('percentiles and clipping shares', () => {
    const hist = new Uint32Array(256);
    hist[0] = 10;
    hist[100] = 80;
    hist[255] = 10;
    const m = lightMetrics(hist);
    expect(m.mean).toBeCloseTo((100 * 80 + 255 * 10) / 100, 6);
    expect(m.p5).toBe(0);
    expect(m.p95).toBe(255);
    expect(m.clippedHigh).toBeCloseTo(0.1, 6);
    expect(m.clippedLow).toBeCloseTo(0.1, 6);
  });

  it('balance of the two halves', () => {
    const b = halfMeans(
      luma((x) => (x < N / 2 ? [60, 60, 60] : [180, 180, 180])),
      N,
      N,
    );
    expect(b.left).toBeCloseTo(60, 0);
    expect(b.right).toBeCloseTo(180, 0);
  });
});

/** A sharp checkerboard and the same pattern box-blurred. */
function checker(blurRadius: number) {
  const base = luma((x, y) => ((((x >> 2) + (y >> 2)) & 1) === 0 ? [40, 40, 40] : [210, 210, 210]));
  if (blurRadius === 0) return base;
  const out = new Uint8Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -blurRadius; dy <= blurRadius; dy++)
        for (let dx = -blurRadius; dx <= blurRadius; dx++) {
          const xx = Math.min(N - 1, Math.max(0, x + dx));
          const yy = Math.min(N - 1, Math.max(0, y + dy));
          s += base[yy * N + xx]!;
          n++;
        }
      out[y * N + x] = Math.round(s / n);
    }
  return out;
}

describe('sharpness', () => {
  it('drops when the image is blurred', () => {
    const sharp = laplacianVariance(checker(0), N, N);
    const soft = laplacianVariance(checker(1), N, N);
    const softer = laplacianVariance(checker(3), N, N);
    expect(sharp).toBeGreaterThan(soft);
    expect(soft).toBeGreaterThan(softer);
    expect(sharp).toBeGreaterThan(SHARPNESS_FLOOR * 10);
  });

  it('is zero on a flat image', () => {
    expect(laplacianVariance(new Uint8Array(N * N).fill(128), N, N)).toBe(0);
  });

  it('the tracker rejects motion blur relative to the recent peak and gross blur absolutely', () => {
    const t = new SharpnessTracker(1000);
    expect(t.push(400, 0)).toBe(true);
    expect(t.push(380, 100)).toBe(true);
    expect(t.push(120, 200)).toBe(false); // motion blur: well below the recent peak
    expect(t.push(390, 300)).toBe(true);
    // The old peak leaves the window.
    expect(t.push(150, 1500)).toBe(true);
    expect(t.push(SHARPNESS_FLOOR - 1, 1600)).toBe(false);
  });
});
