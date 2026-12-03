/**
 * Callout label layout for the Studio canvas: labels stand in a left and a right column (as in screen 2), each
 * label at the height of its anchor when possible, never overlapping, with leader lines drawn from the label to
 * the anchor. Pure and allocation-light: it runs whenever the camera moves.
 */

export interface CalloutInput {
  readonly id: string;
  /** Anchor on screen, CSS px from the canvas' top-left. */
  readonly x: number;
  readonly y: number;
  /** Higher stays when a column is full (planned points over structures). */
  readonly priority?: number;
}

export interface CalloutPlacement {
  readonly id: string;
  readonly side: 'left' | 'right';
  readonly anchorX: number;
  readonly anchorY: number;
  /** Near edge of the label (right edge on the left side, left edge on the right side). */
  readonly labelX: number;
  /** Vertical centre of the label. */
  readonly labelY: number;
}

export interface CalloutLayoutOptions {
  readonly width: number;
  readonly height: number;
  /** Screen x of the face's centre line: anchors left of it get a label on the left. Default width / 2. */
  readonly centerX?: number;
  /** Vertical space one label needs, px (two lines of 11 px text). Default 34. */
  readonly slot?: number;
  /** Free margin at the top and bottom of the canvas, px. Default 44. */
  readonly margin?: number;
  /** Horizontal distance between the outermost anchor (or the head's edge) and its column, px. Default 40. */
  readonly gap?: number;
  /**
   * Horizontal extent of the head on screen (px): columns stand outside it so labels never sit on the face.
   * Default: the anchors' own extent.
   */
  readonly headLeft?: number;
  readonly headRight?: number;
  /** Room a label needs between the column and the canvas edge, px. Default 140. */
  readonly labelWidth?: number;
}

/** Lays out callouts; items that do not fit in their column (lowest priority first) are left out. */
export function layoutCallouts(
  items: readonly CalloutInput[],
  options: CalloutLayoutOptions,
): CalloutPlacement[] {
  const { width, height } = options;
  const centerX = options.centerX ?? width / 2;
  const slot = options.slot ?? 34;
  const margin = options.margin ?? 44;
  const gap = options.gap ?? 40;
  const labelWidth = options.labelWidth ?? 140;
  const left: CalloutInput[] = [];
  const right: CalloutInput[] = [];
  for (const item of items) {
    if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
    (item.x < centerX ? left : right).push(item);
  }
  const top = margin;
  const bottom = Math.max(top, height - margin);
  const out: CalloutPlacement[] = [];
  if (left.length > 0) {
    const minX = Math.min(...left.map((i) => i.x), options.headLeft ?? Infinity);
    const column = clamp(minX - gap, Math.min(labelWidth, centerX), centerX);
    for (const p of stack(left, top, bottom, slot)) {
      out.push({
        id: p.item.id,
        side: 'left',
        anchorX: p.item.x,
        anchorY: p.item.y,
        labelX: column,
        labelY: p.y,
      });
    }
  }
  if (right.length > 0) {
    const maxX = Math.max(...right.map((i) => i.x), options.headRight ?? -Infinity);
    const column = clamp(maxX + gap, centerX, Math.max(centerX, width - labelWidth));
    for (const p of stack(right, top, bottom, slot)) {
      out.push({
        id: p.item.id,
        side: 'right',
        anchorX: p.item.x,
        anchorY: p.item.y,
        labelX: column,
        labelY: p.y,
      });
    }
  }
  return out;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/** Places labels of one column between top and bottom, `slot` apart, as close as possible to their anchors. */
function stack(
  items: CalloutInput[],
  top: number,
  bottom: number,
  slot: number,
): { item: CalloutInput; y: number }[] {
  const capacity = Math.max(1, Math.floor((bottom - top) / slot) + 1);
  let kept = items;
  if (kept.length > capacity) {
    kept = [...items]
      .map((item, order) => ({ item, order }))
      .sort((a, b) => (b.item.priority ?? 0) - (a.item.priority ?? 0) || a.order - b.order)
      .slice(0, capacity)
      .map((e) => e.item);
  }
  const sorted = [...kept].sort((a, b) => a.y - b.y);
  const ys = sorted.map((i) => clamp(i.y, top, bottom));
  // Push down to remove overlaps, then pull up from the bottom edge.
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + slot);
  if (ys.length > 0 && ys[ys.length - 1]! > bottom) {
    ys[ys.length - 1] = bottom;
    for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i]!, ys[i + 1]! - slot);
  }
  return sorted.map((item, i) => ({ item, y: ys[i]! }));
}
