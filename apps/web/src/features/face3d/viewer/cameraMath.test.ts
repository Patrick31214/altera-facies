import { describe, expect, it } from 'vitest';
import {
  cameraPosition,
  clampState,
  dragOrbit,
  easeInOutCubic,
  fitDistance,
  lerpState,
  orbitAzimuth,
  orbitLimits,
  panState,
  pixelRatioCap,
  PRESET_ANGLES,
  presetState,
  wheelZoomFactor,
  wrapAngle,
  zoomState,
  type OrbitState,
} from './cameraMath';
import { chooseLod, screenCoverage } from './lodMath';

const bounds = { center: [0, 0.01, -0.02] as const, radius: 0.12 };
const state = (patch: Partial<OrbitState> = {}): OrbitState => ({
  azimuth: 0,
  elevation: 0,
  distance: 1,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
  ...patch,
});

describe('camera presets', () => {
  it('front looks along −Z at the head centre from +Z', () => {
    const s = presetState('front', bounds, 16 / 9);
    const p = cameraPosition(s, [0, 0, 0]);
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(0.01);
    expect(p[2]).toBeGreaterThan(0.3);
  });

  it('profile and three-quarter turn towards +X', () => {
    const profile = cameraPosition(presetState('profile', bounds, 1), [0, 0, 0]);
    expect(profile[0]).toBeGreaterThan(0.3);
    expect(profile[2]).toBeCloseTo(-0.02, 6);
    const tq = cameraPosition(presetState('three_quarter', bounds, 1), [0, 0, 0]);
    expect(tq[0]).toBeGreaterThan(0);
    expect(tq[2]).toBeGreaterThan(0);
    expect(PRESET_ANGLES.three_quarter.azimuth).toBeCloseTo((40 * Math.PI) / 180);
  });

  it('fits the head in portrait and landscape viewports', () => {
    const wide = fitDistance(0.12, 2);
    const tall = fitDistance(0.12, 0.5);
    // A narrow viewport (phone) needs a farther camera to fit the width.
    expect(tall).toBeGreaterThan(wide);
    const limits = orbitLimits(bounds, 1);
    expect(limits.minDistance).toBeLessThan(fitDistance(0.12, 1));
    expect(limits.maxDistance).toBeGreaterThan(fitDistance(0.12, 1));
  });
});

describe('orbit maths', () => {
  it('eases and interpolates along the shorter arc', () => {
    expect(easeInOutCubic(-1)).toBe(0);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutCubic(2)).toBe(1);
    const out = state();
    lerpState(state({ azimuth: 3 }), state({ azimuth: -3, distance: 2 }), 1, out);
    expect(out.azimuth).toBeCloseTo(3 + wrapAngle(-6));
    expect(Math.abs(out.azimuth - 3)).toBeLessThan(1);
    expect(out.distance).toBe(2);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(4)).toBeCloseTo(4 - 2 * Math.PI);
  });

  it('turns exactly once in a turntable', () => {
    expect(orbitAzimuth(0.5, 0)).toBeCloseTo(0.5);
    expect(orbitAzimuth(0.5, 7000)).toBeCloseTo(0.5 + 2 * Math.PI);
    expect(orbitAzimuth(0, 99999, 1000)).toBeCloseTo(2 * Math.PI);
  });

  it('clamps elevation and distance', () => {
    const s = clampState(state({ elevation: 3, distance: 100 }), {
      minDistance: 0.1,
      maxDistance: 2,
      maxElevation: 1,
    });
    expect(s.elevation).toBe(1);
    expect(s.distance).toBe(2);
    expect(
      clampState(state({ elevation: -3, distance: 0 }), {
        minDistance: 0.1,
        maxDistance: 2,
        maxElevation: 1,
      }),
    ).toMatchObject({
      elevation: -1,
      distance: 0.1,
    });
  });

  it('drags, zooms and pans in screen space', () => {
    const s = dragOrbit(state(), 100, -50, 1000);
    expect(s.azimuth).toBeLessThan(0);
    expect(s.elevation).toBeLessThan(0);
    expect(zoomState(state(), 0.5).distance).toBe(0.5);
    // Dragging right moves the head right: the target goes left (−X) when looking from the front.
    const p = panState(state(), 100, 0, 800);
    expect(p.targetX).toBeLessThan(0);
    expect(p.targetY).toBeCloseTo(0);
    const up = panState(state({ azimuth: Math.PI / 2 }), 0, 100, 800);
    expect(up.targetY).toBeGreaterThan(0);
  });

  it('maps wheel deltas to bounded zoom factors', () => {
    expect(wheelZoomFactor(100, 0)).toBeGreaterThan(1);
    expect(wheelZoomFactor(-100, 0)).toBeLessThan(1);
    expect(wheelZoomFactor(3, 1)).toBeCloseTo(wheelZoomFactor(48, 0));
    expect(wheelZoomFactor(1, 2)).toBeCloseTo(Math.exp(0.6));
    expect(wheelZoomFactor(1e6, 0)).toBeCloseTo(Math.E);
  });

  it('caps the pixel ratio on phones', () => {
    expect(pixelRatioCap(true, 390)).toBe(1.5);
    expect(pixelRatioCap(true, 1024)).toBe(2);
    expect(pixelRatioCap(false, 390)).toBe(2);
  });
});

describe('level of detail', () => {
  it('measures screen coverage of the bounding sphere', () => {
    expect(screenCoverage(1, 0.5, 30)).toBe(Infinity);
    const near = screenCoverage(0.12, 0.5, 30);
    const far = screenCoverage(0.12, 2, 30);
    expect(near).toBeGreaterThan(far);
    // A sphere whose angular radius equals half the field of view fills the viewport height.
    expect(screenCoverage(Math.sin((15 * Math.PI) / 180), 1, 30)).toBeCloseTo(1);
  });

  it('chooses the level from MSFT_screencoverage thresholds', () => {
    const t = [0.5, 0.2, 0];
    expect(chooseLod(0.8, t, 3)).toBe(0);
    expect(chooseLod(0.3, t, 3)).toBe(1);
    expect(chooseLod(0.05, t, 3)).toBe(2);
    expect(chooseLod(0.05, [0.5, 0.2, 0.1], 3)).toBe(2);
    expect(chooseLod(0.05, null, 3)).toBe(0);
    expect(chooseLod(0.05, [], 3)).toBe(0);
    expect(chooseLod(0.05, t, 1)).toBe(0);
    // Fewer thresholds than levels: stay on the last described level.
    expect(chooseLod(0.05, [0.5, 0.2], 3)).toBe(1);
  });
});
