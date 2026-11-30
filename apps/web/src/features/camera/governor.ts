/**
 * Adapts face detection to the device so the camera stays fluid (≥ 30 fps on a mid-range phone):
 * - level 0 `full`: detection on every camera frame at the stream resolution;
 * - level 1 `reduced`: detection on a frame downscaled to 480 px (the long side);
 * - level 2 `minimal`: downscaled and on every second frame.
 * Slow detections step down after a sustained period; fast ones step back up after a longer one (hysteresis).
 */
export type PerformanceLevel = 0 | 1 | 2;

export const GOVERNOR = {
  /** Exponential moving average weight of each new detection time. */
  alpha: 0.15,
  /** Above this average (ms) for `downAfterMs`, step down. */
  slowMs: 24,
  downAfterMs: 1200,
  /** Below this average (ms) for `upAfterMs`, step up. */
  fastMs: 11,
  upAfterMs: 4000,
  /** Long side of the downscaled detection frame. */
  reducedLongSide: 480,
} as const;

export class PerformanceGovernor {
  level: PerformanceLevel = 0;
  averageMs = 0;
  private slowSince: number | null = null;
  private fastSince: number | null = null;
  private frame = 0;

  constructor(initial: PerformanceLevel = 0) {
    this.level = initial;
  }

  /** Whether this camera frame should be sent to the detector. */
  shouldDetect(): boolean {
    this.frame = (this.frame + 1) % 2;
    return this.level < 2 || this.frame === 0;
  }

  get downscale(): boolean {
    return this.level >= 1;
  }

  /** Records one detection's duration; returns true when the level changed. */
  record(durationMs: number, nowMs: number): boolean {
    this.averageMs =
      this.averageMs === 0 ? durationMs : this.averageMs + (durationMs - this.averageMs) * GOVERNOR.alpha;
    if (this.averageMs > GOVERNOR.slowMs) {
      this.fastSince = null;
      this.slowSince ??= nowMs;
      if (this.level < 2 && nowMs - this.slowSince >= GOVERNOR.downAfterMs) {
        this.level = (this.level + 1) as PerformanceLevel;
        this.slowSince = nowMs;
        // A cheaper level makes each detection faster; start its average fresh.
        this.averageMs = 0;
        return true;
      }
    } else if (this.averageMs < GOVERNOR.fastMs) {
      this.slowSince = null;
      this.fastSince ??= nowMs;
      if (this.level > 0 && nowMs - this.fastSince >= GOVERNOR.upAfterMs) {
        this.level = (this.level - 1) as PerformanceLevel;
        this.fastSince = nowMs;
        this.averageMs = 0;
        return true;
      }
    } else {
      this.slowSince = null;
      this.fastSince = null;
    }
    return false;
  }
}

/** Size of the downscaled detection frame for a camera frame of width × height. */
export function reducedSize(
  width: number,
  height: number,
  longSide: number = GOVERNOR.reducedLongSide,
): [number, number] {
  const scale = Math.min(1, longSide / Math.max(width, height, 1));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}
