import type { Vec3 } from './types';

/**
 * Diverging colour map for Beauty Evolution heat maps: −range (loss of volume) blue … 0 neutral pearl … +range
 * (gain) warm amber. Blue against orange stays distinguishable for protanopia, deuteranopia and tritanopia, and
 * both ends are darker than the neutral middle, so the sign also reads in greyscale. Stops are interpolated in
 * OKLab (perceptually even steps) and cached in a 257-entry table.
 */

export interface ColorStop {
  /** Position in [−1, 1] of the symmetric range. */
  readonly at: number;
  readonly hex: string;
}

export const HEAT_MAP_STOPS: readonly ColorStop[] = [
  { at: -1, hex: '#2E5BC9' },
  { at: -0.5, hex: '#8DA5E6' },
  { at: 0, hex: '#E7E3EC' },
  { at: 0.5, hex: '#EFB36B' },
  { at: 1, hex: '#C8661F' },
];

/** Default range of the Studio heat map, mm. */
export const DEFAULT_HEAT_RANGE_MM = 2;

/** Colour of vertices without a value (missing in one of the heads). */
export const HEAT_MAP_MISSING: Vec3 = [0.42, 0.41, 0.47];

// Odd, so that 0 mm falls exactly on the neutral middle entry.
const LUT_SIZE = 257;
let lut: Float32Array | null = null;

export function hexToRgb(hex: string): Vec3 {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new RangeError(`not a #RRGGBB colour: ${hex}`);
  const n = Number.parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(rgb: Vec3): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

function toOklab([r, g, b]: Vec3): Vec3 {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, A, B]: Vec3): Vec3 {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const clamp = (c: number) => Math.min(1, Math.max(0, linearToSrgb(c)));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** sRGB colour at normalised position x ∈ [−1, 1] (clamped), interpolated in OKLab between the stops. */
export function colorAt(x: number): Vec3 {
  const t = Math.min(1, Math.max(-1, x));
  let i = 0;
  while (i < HEAT_MAP_STOPS.length - 2 && t > HEAT_MAP_STOPS[i + 1]!.at) i++;
  const a = HEAT_MAP_STOPS[i]!;
  const b = HEAT_MAP_STOPS[i + 1]!;
  const f = (t - a.at) / (b.at - a.at);
  const la = toOklab(hexToRgb(a.hex));
  const lb = toOklab(hexToRgb(b.hex));
  return fromOklab([la[0] + (lb[0] - la[0]) * f, la[1] + (lb[1] - la[1]) * f, la[2] + (lb[2] - la[2]) * f]);
}

function table(): Float32Array {
  if (lut) return lut;
  const t = new Float32Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const c = colorAt((i / (LUT_SIZE - 1)) * 2 - 1);
    t[i * 3] = c[0];
    t[i * 3 + 1] = c[1];
    t[i * 3 + 2] = c[2];
  }
  lut = t;
  return t;
}

/** sRGB colour (0–1) of a displacement in mm for a symmetric range (default ±2 mm). */
export function divergingColor(valueMm: number, rangeMm = DEFAULT_HEAT_RANGE_MM): Vec3 {
  if (!Number.isFinite(valueMm)) return HEAT_MAP_MISSING;
  const t = table();
  const i = lutIndex(valueMm, rangeMm);
  return [t[i]!, t[i + 1]!, t[i + 2]!];
}

function lutIndex(valueMm: number, rangeMm: number): number {
  const x = Math.min(1, Math.max(-1, valueMm / rangeMm));
  return Math.round(((x + 1) / 2) * (LUT_SIZE - 1)) * 3;
}

export interface HeatMapOptions {
  /** Symmetric range in mm (default ±2). */
  readonly rangeMm?: number;
  /** Linear-light output for WebGL vertex colours (default false = sRGB). */
  readonly linear?: boolean;
  /** Colour for NaN values (sRGB). */
  readonly missing?: Vec3;
}

/** Per-vertex RGB (V × 3) for a per-vertex displacement field. Reuses `out` when given (no allocation). */
export function heatMapColors(
  values: Float32Array,
  options: HeatMapOptions = {},
  out: Float32Array = new Float32Array(values.length * 3),
): Float32Array {
  const rangeMm = options.rangeMm ?? DEFAULT_HEAT_RANGE_MM;
  if (!(rangeMm > 0)) throw new RangeError('the heat-map range must be positive');
  if (out.length !== values.length * 3) throw new RangeError('output must hold values × 3 entries');
  const t = table();
  const missing = options.missing ?? HEAT_MAP_MISSING;
  const linear = options.linear === true;
  for (let v = 0; v < values.length; v++) {
    const d = values[v]!;
    let r: number;
    let g: number;
    let b: number;
    if (Number.isFinite(d)) {
      const i = lutIndex(d, rangeMm);
      r = t[i]!;
      g = t[i + 1]!;
      b = t[i + 2]!;
    } else {
      [r, g, b] = missing;
    }
    out[v * 3] = linear ? srgbToLinear(r) : r;
    out[v * 3 + 1] = linear ? srgbToLinear(g) : g;
    out[v * 3 + 2] = linear ? srgbToLinear(b) : b;
  }
  return out;
}

/** CSS gradient (left = −range, right = +range) for the heat-map legend. */
export function heatMapGradientCss(steps = 9): string {
  if (!Number.isInteger(steps) || steps < 2) throw new RangeError('at least 2 steps');
  const parts: string[] = [];
  for (let i = 0; i < steps; i++) {
    const x = (i / (steps - 1)) * 2 - 1;
    parts.push(`${rgbToHex(colorAt(x))} ${Math.round((i / (steps - 1)) * 100)}%`);
  }
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}
