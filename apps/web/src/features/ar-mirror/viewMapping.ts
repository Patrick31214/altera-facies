/**
 * The camera frame is shown "cover"-fitted (fills the view, cropping the excess) and mirrored, like a real mirror.
 * The GPU shaders and the 2D callout overlay use the same mapping from normalized camera coordinates to the view.
 */
export interface CoverCrop {
  /** Visible region of the camera frame, normalized (u0, v0) and its size (uSpan, vSpan). */
  readonly u0: number;
  readonly v0: number;
  readonly uSpan: number;
  readonly vSpan: number;
}

export function coverCrop(videoW: number, videoH: number, viewW: number, viewH: number): CoverCrop {
  if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) return { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
  const videoAspect = videoW / videoH;
  const viewAspect = viewW / viewH;
  if (videoAspect > viewAspect) {
    const uSpan = viewAspect / videoAspect;
    return { u0: (1 - uSpan) / 2, v0: 0, uSpan, vSpan: 1 };
  }
  const vSpan = videoAspect / viewAspect;
  return { u0: 0, v0: (1 - vSpan) / 2, uSpan: 1, vSpan };
}

/** Normalized camera coordinates → view pixels (mirrored when `mirrored`). */
export function toView(
  x: number,
  y: number,
  crop: CoverCrop,
  viewW: number,
  viewH: number,
  mirrored: boolean,
): [number, number] {
  const px = (x - crop.u0) / crop.uSpan;
  const py = (y - crop.v0) / crop.vSpan;
  return [(mirrored ? 1 - px : px) * viewW, py * viewH];
}

/** Allocation-free form of `toView` for the per-frame path. */
export function toViewInto(
  x: number,
  y: number,
  crop: CoverCrop,
  viewW: number,
  viewH: number,
  mirrored: boolean,
  out: Float64Array,
): Float64Array {
  const px = (x - crop.u0) / crop.uSpan;
  const py = (y - crop.v0) / crop.vSpan;
  out[0] = (mirrored ? 1 - px : px) * viewW;
  out[1] = py * viewH;
  return out;
}
