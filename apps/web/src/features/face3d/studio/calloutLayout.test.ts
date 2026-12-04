import { describe, expect, it } from 'vitest';
import { layoutCallouts, type CalloutInput } from './calloutLayout';

const opts = { width: 1000, height: 600 };

function overlaps(ys: number[], slot: number) {
  const sorted = [...ys].sort((a, b) => a - b);
  return sorted.some((y, i) => i > 0 && y - sorted[i - 1]! < slot - 1e-9);
}

describe('callout layout', () => {
  it('puts labels in a left and a right column at their anchor heights', () => {
    const items: CalloutInput[] = [
      { id: 'a', x: 420, y: 200 },
      { id: 'b', x: 600, y: 300 },
    ];
    const out = layoutCallouts(items, opts);
    const a = out.find((p) => p.id === 'a')!;
    const b = out.find((p) => p.id === 'b')!;
    expect(a).toMatchObject({ side: 'left', labelX: 380, labelY: 200, anchorX: 420 });
    expect(b).toMatchObject({ side: 'right', labelX: 640, labelY: 300 });
  });

  it('never overlaps labels of one column and keeps them inside the canvas', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, x: 300 + i, y: 250 + i * 3 }));
    const out = layoutCallouts(items, { ...opts, slot: 30, margin: 40 });
    expect(out).toHaveLength(8);
    expect(
      overlaps(
        out.map((p) => p.labelY),
        30,
      ),
    ).toBe(false);
    for (const p of out) {
      expect(p.labelY).toBeGreaterThanOrEqual(40);
      expect(p.labelY).toBeLessThanOrEqual(560);
    }
    // Order follows the anchors: top anchor, top label.
    const byAnchor = [...out].sort((a, b) => a.anchorY - b.anchorY).map((p) => p.id);
    const byLabel = [...out].sort((a, b) => a.labelY - b.labelY).map((p) => p.id);
    expect(byLabel).toEqual(byAnchor);
  });

  it('pulls labels up from the bottom edge', () => {
    const items = [
      { id: 'a', x: 100, y: 590 },
      { id: 'b', x: 100, y: 595 },
    ];
    const out = layoutCallouts(items, { ...opts, margin: 40, slot: 34 });
    const ys = out.map((p) => p.labelY).sort((a, b) => a - b);
    expect(ys).toEqual([526, 560]);
  });

  it('drops the lowest priorities when a column is full', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, x: 700, y: 100 + i, priority: 0 }));
    items.push({ id: 'point', x: 700, y: 500, priority: 2 });
    const out = layoutCallouts(items, { width: 1000, height: 200, margin: 20, slot: 40 });
    // (200 − 40) / 40 + 1 = 5 slots.
    expect(out).toHaveLength(5);
    expect(out.map((p) => p.id)).toContain('point');
    expect(
      overlaps(
        out.map((p) => p.labelY),
        40,
      ),
    ).toBe(false);
  });

  it('stands outside the head silhouette and clamps columns to the canvas', () => {
    const items = [
      { id: 'l', x: 480, y: 300 },
      { id: 'r', x: 520, y: 300 },
    ];
    const out = layoutCallouts(items, { ...opts, centerX: 500, headLeft: 300, headRight: 700, gap: 20 });
    expect(out.find((p) => p.id === 'l')!.labelX).toBe(280);
    expect(out.find((p) => p.id === 'r')!.labelX).toBe(720);
    const clamped = layoutCallouts(items, {
      ...opts,
      centerX: 500,
      headLeft: 20,
      headRight: 990,
      labelWidth: 140,
    });
    expect(clamped.find((p) => p.id === 'l')!.labelX).toBe(140);
    expect(clamped.find((p) => p.id === 'r')!.labelX).toBe(860);
  });

  it('ignores anchors without a screen position and handles empty input', () => {
    expect(layoutCallouts([{ id: 'x', x: Number.NaN, y: 10 }], opts)).toEqual([]);
    expect(layoutCallouts([], opts)).toEqual([]);
  });
});
