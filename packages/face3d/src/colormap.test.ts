import { describe, expect, it } from 'vitest';
import {
  colorAt,
  divergingColor,
  HEAT_MAP_MISSING,
  HEAT_MAP_STOPS,
  heatMapColors,
  heatMapGradientCss,
  hexToRgb,
  linearToSrgb,
  rgbToHex,
  srgbToLinear,
} from './colormap';
import type { Vec3 } from './types';

/** Relative luminance (WCAG). */
const luminance = (c: Vec3) =>
  0.2126 * srgbToLinear(c[0]) + 0.7152 * srgbToLinear(c[1]) + 0.0722 * srgbToLinear(c[2]);

/** Machado et al. (2009) deuteranopia simulation, severity 1. */
function deuteranopia([r, g, b]: Vec3): Vec3 {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  return [
    linearToSrgb(Math.min(1, Math.max(0, 0.367322 * lr + 0.860646 * lg - 0.227968 * lb))),
    linearToSrgb(Math.min(1, Math.max(0, 0.280085 * lr + 0.672501 * lg + 0.047413 * lb))),
    linearToSrgb(Math.min(1, Math.max(0, -0.01182 * lr + 0.04294 * lg + 0.968881 * lb))),
  ];
}

describe('diverging colour map', () => {
  it('hits the stops and stays neutral at zero', () => {
    for (const stop of HEAT_MAP_STOPS) expect(rgbToHex(colorAt(stop.at))).toBe(stop.hex.toLowerCase());
    expect(rgbToHex(divergingColor(0))).toBe('#e7e3ec');
    expect(rgbToHex(divergingColor(-2))).toBe('#2e5bc9');
    expect(rgbToHex(divergingColor(5))).toBe('#c8661f');
    expect(divergingColor(Number.NaN)).toBe(HEAT_MAP_MISSING);
    // A custom range rescales the field.
    expect(divergingColor(-1, 1)).toEqual(divergingColor(-2, 2));
  });

  it('reads the sign by lightness and stays distinguishable for deuteranopia', () => {
    const neutral = luminance(divergingColor(0));
    expect(luminance(divergingColor(-2))).toBeLessThan(neutral);
    expect(luminance(divergingColor(2))).toBeLessThan(neutral);
    const lo = deuteranopia(divergingColor(-1.5));
    const hi = deuteranopia(divergingColor(1.5));
    // Blue end keeps blue dominant, warm end keeps it lowest.
    expect(lo[2]).toBeGreaterThan(lo[0]);
    expect(hi[2]).toBeLessThan(hi[0]);
  });

  it('fills per-vertex colour buffers in sRGB or linear light', () => {
    const values = Float32Array.from([-2, 0, 2, Number.NaN]);
    const srgb = heatMapColors(values);
    expect(srgb.length).toBe(12);
    expect(srgb[9]).toBeCloseTo(HEAT_MAP_MISSING[0]);
    const linear = heatMapColors(
      values,
      { linear: true, rangeMm: 2, missing: [1, 1, 1] },
      new Float32Array(12),
    );
    expect(linear[0]).toBeCloseTo(srgbToLinear(srgb[0]!), 6);
    expect(linear[9]).toBe(1);
    expect(() => heatMapColors(values, { rangeMm: 0 })).toThrow(RangeError);
    expect(() => heatMapColors(values, {}, new Float32Array(3))).toThrow(RangeError);
  });

  it('builds a CSS legend gradient', () => {
    const css = heatMapGradientCss(5);
    expect(css).toBe(
      'linear-gradient(90deg, #2e5bc9 0%, #8da5e6 25%, #e7e3ec 50%, #efb36b 75%, #c8661f 100%)',
    );
    expect(heatMapGradientCss()).toContain('100%');
    expect(() => heatMapGradientCss(1)).toThrow(RangeError);
  });

  it('converts colours', () => {
    expect(hexToRgb('#ff8000')).toEqual([1, 128 / 255, 0]);
    expect(hexToRgb('FF8000')).toEqual([1, 128 / 255, 0]);
    expect(() => hexToRgb('red')).toThrow(RangeError);
    expect(rgbToHex([2, -1, 0.5])).toBe('#ff0080');
    expect(linearToSrgb(srgbToLinear(0.02))).toBeCloseTo(0.02);
    expect(linearToSrgb(srgbToLinear(0.7))).toBeCloseTo(0.7);
  });
});
