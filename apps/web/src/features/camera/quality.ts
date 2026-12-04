import type { FaceFrame } from './faceFrame';
import { faceBox } from './geometry';
import {
  halfMeans,
  laplacianVariance,
  lightMetrics,
  lightVerdict,
  lumaHistogram,
  rgbaToLuma,
  type LightMetrics,
  type LightVerdict,
} from './imageMetrics';

export const QUALITY_CROP = 128;

export interface FaceQuality {
  readonly light: LightMetrics;
  readonly lightVerdict: LightVerdict;
  readonly sharpness: number;
  /** Mean luma of the image-left and image-right halves of the face. */
  readonly balance: { readonly left: number; readonly right: number };
}

/**
 * Samples the face region of a camera frame into a 128 × 128 crop (one GPU-backed drawImage and one small
 * readback) and measures light and sharpness. Call at ≤ 10 Hz; all buffers are reused.
 */
export class FaceQualitySampler {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly luma = new Uint8Array(QUALITY_CROP * QUALITY_CROP);
  private readonly hist = new Uint32Array(256);

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = QUALITY_CROP;
    this.canvas.height = QUALITY_CROP;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }

  sample(source: CanvasImageSource, frame: FaceFrame): FaceQuality | null {
    const ctx = this.ctx;
    if (!ctx || !frame.hasFace || frame.imageWidth === 0) return null;
    const box = faceBox(frame);
    // The inner face (skip hair and background at the edges of the outline box).
    const w = (box.maxX - box.minX) * frame.imageWidth;
    const h = (box.maxY - box.minY) * frame.imageHeight;
    const sx = box.minX * frame.imageWidth + w * 0.15;
    const sy = box.minY * frame.imageHeight + h * 0.12;
    const sw = w * 0.7;
    const sh = h * 0.76;
    if (sw < 8 || sh < 8) return null;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, QUALITY_CROP, QUALITY_CROP);
    const pixels = ctx.getImageData(0, 0, QUALITY_CROP, QUALITY_CROP).data;
    const count = QUALITY_CROP * QUALITY_CROP;
    rgbaToLuma(pixels, count, this.luma);
    const light = lightMetrics(lumaHistogram(this.luma, count, this.hist));
    return {
      light,
      lightVerdict: lightVerdict(light),
      sharpness: laplacianVariance(this.luma, QUALITY_CROP, QUALITY_CROP),
      balance: halfMeans(this.luma, QUALITY_CROP, QUALITY_CROP),
    };
  }
}
