import { describe, expect, it } from 'vitest';
import { faceBox, interOcular, LM, midline, pointOf, thirdsBoundaries, ZONE_REGIONS, zoneFor, type Point } from './overlay2d';

/** A synthetic, upright face: every landmark on a grid, the named ones placed like a real front photo. */
function face(scale = 1, dx = 0, dy = 0): Point[] {
  const pts: Point[] = Array.from({ length: 478 }, (_, i) => [dx + scale * (200 + (i % 20)), dy + scale * (200 + Math.floor(i / 20))] as Point);
  const set = (i: number, x: number, y: number) => (pts[i] = [dx + scale * x, dy + scale * y]);
  set(LM.foreheadTop, 300, 100);
  set(LM.foreheadMid, 300, 140);
  set(LM.glabella, 300, 180);
  set(LM.subnasale, 300, 290);
  set(LM.menton, 300, 420);
  set(LM.chinUpper, 300, 390);
  set(LM.rightEyeOuter, 230, 200);
  set(LM.rightEyeInner, 270, 200);
  set(LM.leftEyeInner, 330, 200);
  set(LM.leftEyeOuter, 370, 200);
  set(468, 250, 200);
  set(473, 350, 200);
  set(LM.rightJaw, 210, 360);
  set(LM.leftJaw, 390, 360);
  return pts;
}

describe('Face AI 2D overlays', () => {
  it('measures the inter-ocular distance from the irises, or the canthi without iris points', () => {
    expect(interOcular(face())).toBe(100);
    expect(interOcular(face().slice(0, 468))).toBe(100);
  });

  it('places thirds, midline and zones, scaling with the face', () => {
    expect(thirdsBoundaries(face())).toEqual([100, 180, 290, 420]);
    expect(thirdsBoundaries(face(), 90)[0]).toBe(90);
    expect(midline(face())).toEqual([[300, 100], [300, 420]]);
    const small = zoneFor(face(), 'forehead')!;
    const big = zoneFor(face(2, 50, 10), 'forehead')!;
    expect(small).toMatchObject({ cx: 300, cy: 120, rx: 85, ry: 24, rotate: 0 });
    expect(big.rx).toBeCloseTo(small.rx * 2);
    expect(big.cx).toBeCloseTo(650);
    // Crow's feet sit outside the outer canthus, on each side.
    expect(zoneFor(face(), 'periorbital_right')!.cx).toBeLessThan(230);
    expect(zoneFor(face(), 'periorbital_left')!.cx).toBeGreaterThan(370);
    expect(zoneFor(face(), 'periorbital')).toEqual(zoneFor(face(), 'periorbital_right'));
    expect(zoneFor(face(), 'jawline_left')!.rotate).toBeCloseTo(-((Math.atan2(60, 90) * 180) / Math.PI), 5);
    expect(zoneFor(face(), 'neck')).toBeNull();
    expect(zoneFor(face().slice(0, 100), 'chin')).toBeNull();
    for (const r of ZONE_REGIONS) expect(zoneFor(face(), r), r).not.toBeNull();
  });

  it('boxes the face with a margin and refuses missing landmarks', () => {
    const box = faceBox(face(), 0);
    expect(box.x).toBe(200);
    expect(box.height).toBe(420 - 100);
    expect(() => pointOf([], 10)).toThrow(/landmark 10 missing/);
  });
});
