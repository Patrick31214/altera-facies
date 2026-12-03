/**
 * Light and sharpness checks on a small, downscaled crop of the face (e.g. 128 × 128 RGBA from a canvas), computed
 * on the device at ≤ 10 Hz. Buffers are reused between calls.
 */

/** Rec. 709 luma of 8-bit sRGB pixels (integer weights, sum 256). */
export function rgbaToLuma(rgba: ArrayLike<number>, pixelCount: number, out: Uint8Array): Uint8Array {
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    out[i] = ((rgba[p] ?? 0) * 54 + (rgba[p + 1] ?? 0) * 183 + (rgba[p + 2] ?? 0) * 19) >> 8;
  }
  return out;
}

export function lumaHistogram(luma: ArrayLike<number>, count: number, out: Uint32Array): Uint32Array {
  out.fill(0);
  for (let i = 0; i < count; i++) {
    const v = luma[i] ?? 0;
    out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

export interface LightMetrics {
  /** Mean luma, 0–255. */
  readonly mean: number;
  /** 5th and 95th percentile luma. */
  readonly p5: number;
  readonly p95: number;
  /** Share of blown highlights (≥ 250) and crushed shadows (≤ 8). */
  readonly clippedHigh: number;
  readonly clippedLow: number;
}

export function lightMetrics(hist: ArrayLike<number>): LightMetrics {
  let total = 0;
  let sum = 0;
  for (let v = 0; v < 256; v++) {
    const n = hist[v] ?? 0;
    total += n;
    sum += n * v;
  }
  if (total === 0) return { mean: 0, p5: 0, p95: 0, clippedHigh: 0, clippedLow: 0 };
  let acc = 0;
  let p5 = -1;
  let p95 = 255;
  let high = 0;
  let low = 0;
  for (let v = 0; v < 256; v++) {
    const n = hist[v] ?? 0;
    acc += n;
    if (p5 < 0 && acc >= total * 0.05) p5 = v;
    if (acc >= total * 0.95) {
      p95 = v;
      break;
    }
  }
  for (let v = 250; v < 256; v++) high += hist[v] ?? 0;
  for (let v = 0; v <= 8; v++) low += hist[v] ?? 0;
  return { mean: sum / total, p5: Math.max(0, p5), p95, clippedHigh: high / total, clippedLow: low / total };
}

export type LightVerdict = 'ok' | 'too_dark' | 'too_bright';

/** Thresholds for a face crop: well exposed skin sits around 100–190 in sRGB luma. */
export const LIGHT_LIMITS = {
  minMean: 75,
  maxMean: 205,
  minP95: 115,
  maxClippedHigh: 0.06,
  maxClippedLow: 0.12,
} as const;

export function lightVerdict(m: LightMetrics): LightVerdict {
  if (
    m.mean < LIGHT_LIMITS.minMean ||
    m.p95 < LIGHT_LIMITS.minP95 ||
    m.clippedLow > LIGHT_LIMITS.maxClippedLow
  ) {
    return 'too_dark';
  }
  if (m.mean > LIGHT_LIMITS.maxMean || m.clippedHigh > LIGHT_LIMITS.maxClippedHigh) return 'too_bright';
  return 'ok';
}

/** Mean luma of the left and right halves (lighting balance, recorded with standardized photos). */
export function halfMeans(
  luma: ArrayLike<number>,
  width: number,
  height: number,
): { left: number; right: number } {
  let l = 0;
  let r = 0;
  const half = width >> 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (x < half) l += luma[row + x] ?? 0;
      else r += luma[row + x] ?? 0;
    }
  }
  return { left: l / (half * height || 1), right: r / ((width - half) * height || 1) };
}

/**
 * Sharpness: variance of the 4-neighbour Laplacian on the luma crop. Higher is sharper; the value depends on the
 * crop size and content, so callers compare it with a fixed floor and with the recent peak (motion blur).
 */
export function laplacianVariance(luma: ArrayLike<number>, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const lap =
        (luma[i - 1] ?? 0) +
        (luma[i + 1] ?? 0) +
        (luma[i - width] ?? 0) +
        (luma[i + width] ?? 0) -
        4 * (luma[i] ?? 0);
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** Absolute floor for a 128 × 128 face crop (only gross blur or a smeared lens fails it). */
export const SHARPNESS_FLOOR = 12;
/** A frame is sharp when it keeps this share of the sharpest frame seen in the last window (motion blur). */
export const SHARPNESS_RELATIVE = 0.55;

/** Tracks the recent peak so motion blur is detected whatever the face's own texture. */
export class SharpnessTracker {
  private readonly windowMs: number;
  private readonly times = new Float64Array(32);
  private readonly values = new Float64Array(32);
  private head = 0;
  private size = 0;

  constructor(windowMs = 1500) {
    this.windowMs = windowMs;
  }

  /** Adds a measurement and returns whether it counts as sharp. */
  push(value: number, nowMs: number): boolean {
    this.times[this.head] = nowMs;
    this.values[this.head] = value;
    this.head = (this.head + 1) % this.times.length;
    this.size = Math.min(this.size + 1, this.times.length);
    let peak = 0;
    for (let k = 0; k < this.size; k++) {
      if (nowMs - (this.times[k] ?? 0) <= this.windowMs) peak = Math.max(peak, this.values[k] ?? 0);
    }
    return value >= SHARPNESS_FLOOR && value >= peak * SHARPNESS_RELATIVE;
  }

  reset(): void {
    this.size = 0;
    this.head = 0;
  }
}
