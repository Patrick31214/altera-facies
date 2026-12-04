/**
 * Places callout labels in two side columns, left and right of the face, without overlaps, each joined to its
 * anchor on the face by a leader line. Pure; it runs at ≤ 10 Hz and the overlay eases the labels toward the new
 * targets every frame while the leader lines follow the anchors at full frame rate.
 */
export interface CalloutInput {
  readonly id: string;
  /** Anchor on screen (CSS px, already mirrored as displayed). */
  readonly anchorX: number;
  readonly anchorY: number;
  readonly width: number;
  readonly height: number;
  /** Higher survives when a column runs out of room. */
  readonly priority: number;
}

export interface CalloutPlacement {
  readonly id: string;
  readonly side: 'left' | 'right';
  readonly anchorX: number;
  readonly anchorY: number;
  /** Label box (CSS px). The leader line ends at the box edge facing the face. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CalloutBounds {
  readonly width: number;
  readonly height: number;
  /** Horizontal extent of the face on screen; columns sit outside it when there is room. */
  readonly faceLeft: number;
  readonly faceRight: number;
  /** Vertical band available for labels (below the top bar, above the layer switcher). */
  readonly top: number;
  readonly bottom: number;
  readonly margin: number;
  /** Horizontal band free of panels (labels never cover the side panels); defaults to the whole width. */
  readonly minX?: number;
  readonly maxX?: number;
  /** Space between labels of a column. */
  readonly gap: number;
  /** Space between a column and the face. */
  readonly faceGap: number;
}

/**
 * Resolves overlaps in one column: centres start at their anchors, a forward pass pushes labels down, a backward
 * pass pulls them back inside the band. Labels keep the vertical order of their anchors, so leader lines never cross.
 */
export function relaxColumn(
  desired: readonly number[],
  heights: readonly number[],
  top: number,
  bottom: number,
  gap: number,
): number[] {
  const n = desired.length;
  const y = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const h = heights[i] ?? 0;
    y[i] = Math.min(Math.max(desired[i] ?? 0, top + h / 2), bottom - h / 2);
  }
  for (let i = 1; i < n; i++) {
    const min = (y[i - 1] ?? 0) + ((heights[i - 1] ?? 0) + (heights[i] ?? 0)) / 2 + gap;
    if ((y[i] ?? 0) < min) y[i] = min;
  }
  const last = n - 1;
  if (n > 0 && (y[last] ?? 0) > bottom - (heights[last] ?? 0) / 2) {
    y[last] = bottom - (heights[last] ?? 0) / 2;
    for (let i = last - 1; i >= 0; i--) {
      const max = (y[i + 1] ?? 0) - ((heights[i + 1] ?? 0) + (heights[i] ?? 0)) / 2 - gap;
      if ((y[i] ?? 0) > max) y[i] = max;
    }
  }
  return y;
}

/** Drops the lowest-priority labels until the column fits its band. */
function fit(items: CalloutInput[], band: number, gap: number): CalloutInput[] {
  const kept = [...items];
  const total = () => kept.reduce((s, c) => s + c.height, 0) + Math.max(0, kept.length - 1) * gap;
  while (kept.length > 0 && total() > band) {
    let worst = 0;
    for (let i = 1; i < kept.length; i++)
      if ((kept[i]?.priority ?? 0) < (kept[worst]?.priority ?? 0)) worst = i;
    kept.splice(worst, 1);
  }
  return kept;
}

export function layoutCallouts(inputs: readonly CalloutInput[], bounds: CalloutBounds): CalloutPlacement[] {
  const centre = (bounds.faceLeft + bounds.faceRight) / 2;
  const band = bounds.bottom - bounds.top;
  const columns: Record<'left' | 'right', CalloutInput[]> = { left: [], right: [] };
  for (const c of inputs) columns[c.anchorX < centre ? 'left' : 'right'].push(c);
  const out: CalloutPlacement[] = [];
  for (const side of ['left', 'right'] as const) {
    const items = fit(columns[side], band, bounds.gap).sort((a, b) => a.anchorY - b.anchorY);
    const ys = relaxColumn(
      items.map((c) => c.anchorY),
      items.map((c) => c.height),
      bounds.top,
      bounds.bottom,
      bounds.gap,
    );
    const minX = Math.max(bounds.margin, bounds.minX ?? 0);
    const maxX = Math.min(bounds.width - bounds.margin, bounds.maxX ?? bounds.width);
    items.forEach((c, i) => {
      const w = Math.min(c.width, (maxX - minX) / 2);
      // Outside the face when there is room, otherwise against the free band's edge.
      const x =
        side === 'left'
          ? Math.max(minX, Math.min(bounds.faceLeft - bounds.faceGap - w, c.anchorX - bounds.faceGap - w))
          : Math.min(maxX - w, Math.max(bounds.faceRight + bounds.faceGap, c.anchorX + bounds.faceGap));
      const cy = ys[i] ?? c.anchorY;
      out.push({
        id: c.id,
        side,
        anchorX: c.anchorX,
        anchorY: c.anchorY,
        x,
        y: cy - c.height / 2,
        width: w,
        height: c.height,
      });
    });
  }
  return out;
}

/** Whether two placed labels overlap (used by tests and by debug assertions). */
export function overlaps(a: CalloutPlacement, b: CalloutPlacement): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
