/**
 * The facial measurements of a reconstructed head (engine `measurements.json`), read defensively and laid out as the
 * Studio's measurements panel shows them. Pure: no React, no fetch.
 *
 * Every value is an estimate on the 3D model (educational, law 18): a precise TrueDepth scan measures within its
 * stated accuracy, a 3D from photos is an estimate of the face, and a reference model is nobody's face.
 */

import type { MessageKey } from '@/i18n';
import type { Fidelity } from '../model';

/** Surface regions of the engine's symmetry report (engine `landmarks/canonical.py` REGIONS), in display order. */
export const SYMMETRY_REGIONS = [
  'forehead',
  'brows',
  'eyes',
  'nose',
  'cheeks',
  'lips',
  'chin',
  'jaw',
] as const;
export type SymmetryRegion = (typeof SYMMETRY_REGIONS)[number];

export interface FacialThirds {
  readonly upperMm: number;
  readonly middleMm: number;
  readonly lowerMm: number;
  readonly upperPercent: number;
  readonly middlePercent: number;
  readonly lowerPercent: number;
  /** The top of the upper third: the hairline found on the photos/scan, or the estimated forehead landmark. */
  readonly upperBoundary: 'hairline_detected' | 'forehead_landmark';
}

export interface BrowHeights {
  /** Brow apex above the eye centre, on the patient's own right and left. */
  readonly rightMm: number;
  readonly leftMm: number;
  /** Left minus right. */
  readonly differenceMm: number;
  readonly higherSide: 'left' | 'right';
}

export interface LipRatio {
  readonly upperMm: number;
  readonly lowerMm: number;
  readonly lowerPerUpper: number;
}

export interface RegionSymmetry {
  readonly region: SymmetryRegion;
  readonly meanAsymmetryMm: number;
  readonly maxAsymmetryMm: number;
  readonly symmetryIndex: number;
}

export interface Symmetry {
  /** 0–100: 100 is a perfectly mirrored face. */
  readonly index: number;
  readonly meanAsymmetryMm: number;
  readonly regions: readonly RegionSymmetry[];
}

export interface Measurements {
  readonly fidelity: Fidelity | null;
  readonly thirds: FacialThirds | null;
  readonly bizygomaticWidthMm: number | null;
  readonly bigonialWidthMm: number | null;
  readonly brows: BrowHeights | null;
  readonly lips: LipRatio | null;
  /** Null when the profile was not visible (front photo only): never guessed. */
  readonly nasolabialAngleDeg: number | null;
  /** The engine said the profile was not visible, so it could not measure the nasolabial angle. */
  readonly profileMissing: boolean;
  readonly symmetry: Symmetry | null;
}

/** The ideal lip proportion the engine compares with (upper : lower). */
export const LIP_REFERENCE_LOWER_PER_UPPER = 1.6;

type Obj = Readonly<Record<string, unknown>>;

function obj(v: unknown): Obj | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** All the named numbers of `o`, or null when any is missing or not finite. */
function nums<K extends string>(o: Obj | null, keys: readonly K[]): Record<K, number> | null {
  if (!o) return null;
  const out = {} as Record<K, number>;
  for (const k of keys) {
    const n = num(o[k]);
    if (n === null) return null;
    out[k] = n;
  }
  return out;
}

const FIDELITIES: readonly Fidelity[] = ['precise', 'estimated', 'reference'];

function parseThirds(v: unknown): FacialThirds | null {
  const o = obj(v);
  const n = nums(o, ['upperMm', 'middleMm', 'lowerMm', 'upperPercent', 'middlePercent', 'lowerPercent']);
  if (!o || !n) return null;
  return {
    ...n,
    upperBoundary: o.upperBoundary === 'hairline_detected' ? 'hairline_detected' : 'forehead_landmark',
  };
}

function parseBrows(v: unknown): BrowHeights | null {
  const o = obj(v);
  const n = nums(o, ['rightMm', 'leftMm']);
  if (!n) return null;
  // Derived here rather than trusted: the two heights are the facts.
  const differenceMm = n.leftMm - n.rightMm;
  return { ...n, differenceMm, higherSide: differenceMm > 0 ? 'left' : 'right' };
}

function parseLips(v: unknown): LipRatio | null {
  const n = nums(obj(v), ['upperMm', 'lowerMm']);
  if (!n || n.upperMm <= 0 || n.lowerMm < 0) return null;
  return { ...n, lowerPerUpper: n.lowerMm / n.upperMm };
}

function parseSymmetry(v: unknown): Symmetry | null {
  const o = obj(v);
  const n = nums(o, ['index', 'meanAsymmetryMm']);
  if (!o || !n) return null;
  const regionsIn = obj(o.regions);
  const regions: RegionSymmetry[] = [];
  for (const region of SYMMETRY_REGIONS) {
    const r = nums(obj(regionsIn?.[region]), ['meanAsymmetryMm', 'maxAsymmetryMm', 'symmetryIndex']);
    if (r) regions.push({ region, ...r });
  }
  return { ...n, regions };
}

/**
 * Reads an engine `measurements.json`. Each section stands on its own: a missing or malformed one is left out and the
 * rest still shows. Null when the document is not a millimetre measurement report or holds nothing usable.
 */
export function parseMeasurements(raw: unknown): Measurements | null {
  const o = obj(raw);
  if (!o || o.unit !== 'mm') return null;
  const nasolabial = o.nasolabialAngleAvailable === false ? null : num(o.nasolabialAngleDeg);
  const m: Measurements = {
    fidelity: FIDELITIES.find((f) => f === o.fidelity) ?? null,
    thirds: parseThirds(o.facialThirds),
    bizygomaticWidthMm: num(o.bizygomaticWidthMm),
    bigonialWidthMm: num(o.bigonialWidthMm),
    brows: parseBrows(o.eyebrowHeight),
    lips: parseLips(o.lipRatio),
    nasolabialAngleDeg: nasolabial,
    profileMissing: o.nasolabialAngleAvailable === false,
    symmetry: parseSymmetry(o.symmetry),
  };
  const empty =
    !m.thirds &&
    m.bizygomaticWidthMm === null &&
    m.bigonialWidthMm === null &&
    !m.brows &&
    !m.lips &&
    m.nasolabialAngleDeg === null &&
    !m.symmetry;
  return empty ? null : m;
}

/** Locale-aware number formats with their units. */
export interface MeasureFormat {
  readonly mm: (n: number) => string;
  readonly percent: (n: number) => string;
  readonly degrees: (n: number) => string;
  readonly decimal: (n: number) => string;
}

export function measureFormat(locale: string): MeasureFormat {
  const mm = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millimeter', maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { style: 'unit', unit: 'percent', maximumFractionDigits: 0 });
  const deg = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'degree',
    unitDisplay: 'narrow',
    maximumFractionDigits: 0,
  });
  const dec = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  return {
    mm: (n) => mm.format(n),
    percent: (n) => pct.format(n),
    degrees: (n) => deg.format(n),
    decimal: (n) => dec.format(n),
  };
}

/** A label with its parameters (interpolated by the catalog). */
export interface Text {
  readonly key: MessageKey;
  readonly params?: Readonly<Record<string, string>>;
}

export interface MeasureRow {
  readonly id: string;
  readonly label: Text;
  readonly value: string;
  /** A second line under the value: a reference or what the number is measured from. */
  readonly hint?: Text;
}

export interface MeasureGroup {
  readonly id: 'thirds' | 'widths' | 'brows' | 'lips' | 'nose' | 'symmetry';
  readonly title: MessageKey;
  readonly rows: readonly MeasureRow[];
  readonly note?: Text;
}

/** The panel's groups, in reading order (top of the face to the bottom, then symmetry), without empty groups. */
export function measurementGroups(m: Measurements, f: MeasureFormat): MeasureGroup[] {
  const groups: MeasureGroup[] = [];
  const t = m.thirds;
  if (t) {
    const third = (id: 'upper' | 'middle' | 'lower', mm: number, pct: number): MeasureRow => ({
      id,
      label: { key: `studio.measure.thirds.${id}` },
      value: `${f.mm(mm)} · ${f.percent(pct)}`,
    });
    groups.push({
      id: 'thirds',
      title: 'studio.measure.thirds.title',
      rows: [
        third('upper', t.upperMm, t.upperPercent),
        third('middle', t.middleMm, t.middlePercent),
        third('lower', t.lowerMm, t.lowerPercent),
      ],
      note: {
        key:
          t.upperBoundary === 'hairline_detected'
            ? 'studio.measure.thirds.fromHairline'
            : 'studio.measure.thirds.fromLandmark',
      },
    });
  }
  const widths: MeasureRow[] = [];
  if (m.bizygomaticWidthMm !== null)
    widths.push({
      id: 'bizygomatic',
      label: { key: 'studio.measure.widths.bizygomatic' },
      value: f.mm(m.bizygomaticWidthMm),
    });
  if (m.bigonialWidthMm !== null)
    widths.push({
      id: 'bigonial',
      label: { key: 'studio.measure.widths.bigonial' },
      value: f.mm(m.bigonialWidthMm),
    });
  if (m.bizygomaticWidthMm !== null && m.bigonialWidthMm !== null && m.bizygomaticWidthMm > 0)
    widths.push({
      id: 'jawPerCheek',
      label: { key: 'studio.measure.widths.ratio' },
      value: f.percent((100 * m.bigonialWidthMm) / m.bizygomaticWidthMm),
    });
  if (widths.length) groups.push({ id: 'widths', title: 'studio.measure.widths.title', rows: widths });
  const b = m.brows;
  if (b) {
    const diff = Math.abs(b.differenceMm);
    groups.push({
      id: 'brows',
      title: 'studio.measure.brows.title',
      rows: [
        { id: 'right', label: { key: 'studio.measure.brows.right' }, value: f.mm(b.rightMm) },
        { id: 'left', label: { key: 'studio.measure.brows.left' }, value: f.mm(b.leftMm) },
        {
          id: 'difference',
          label: { key: 'studio.measure.brows.difference' },
          value: f.mm(diff),
          // Below the display precision the brows read as level, whatever the sign.
          hint: {
            key:
              diff < 0.05
                ? 'studio.measure.brows.level'
                : b.higherSide === 'left'
                  ? 'studio.measure.brows.higherLeft'
                  : 'studio.measure.brows.higherRight',
          },
        },
      ],
      note: { key: 'studio.measure.brows.note' },
    });
  }
  const l = m.lips;
  if (l) {
    groups.push({
      id: 'lips',
      title: 'studio.measure.lips.title',
      rows: [
        { id: 'upper', label: { key: 'studio.measure.lips.upper' }, value: f.mm(l.upperMm) },
        { id: 'lower', label: { key: 'studio.measure.lips.lower' }, value: f.mm(l.lowerMm) },
        {
          id: 'ratio',
          label: { key: 'studio.measure.lips.ratio' },
          value: `1 : ${f.decimal(l.lowerPerUpper)}`,
          hint: {
            key: 'studio.measure.lips.reference',
            params: { ratio: `1 : ${f.decimal(LIP_REFERENCE_LOWER_PER_UPPER)}` },
          },
        },
      ],
    });
  }
  if (m.nasolabialAngleDeg !== null)
    groups.push({
      id: 'nose',
      title: 'studio.measure.nose.title',
      rows: [
        {
          id: 'nasolabial',
          label: { key: 'studio.measure.nose.nasolabial' },
          value: f.degrees(m.nasolabialAngleDeg),
        },
      ],
    });
  else if (m.profileMissing)
    groups.push({
      id: 'nose',
      title: 'studio.measure.nose.title',
      rows: [],
      note: { key: 'studio.measure.nose.needsProfile' },
    });
  const s = m.symmetry;
  if (s) {
    groups.push({
      id: 'symmetry',
      title: 'studio.measure.symmetry.title',
      rows: [
        {
          id: 'index',
          label: { key: 'studio.measure.symmetry.index' },
          value: f.percent(s.index),
          hint: { key: 'studio.measure.symmetry.mean', params: { mm: f.mm(s.meanAsymmetryMm) } },
        },
        ...s.regions.map((r): MeasureRow => ({
          id: r.region,
          label: { key: `studio.measure.region.${r.region}` },
          value: f.percent(r.symmetryIndex),
          hint: {
            key: 'studio.measure.symmetry.regionDetail',
            params: { mean: f.mm(r.meanAsymmetryMm), max: f.mm(r.maxAsymmetryMm) },
          },
        })),
      ],
    });
  }
  return groups;
}

/** How far to trust the numbers, from the head's fidelity (the document's own when present). */
export function measurementTrust(fidelity: Fidelity | null): MessageKey {
  if (fidelity === 'precise') return 'studio.measure.trust.precise';
  if (fidelity === 'reference') return 'studio.measure.trust.reference';
  return 'studio.measure.trust.estimated';
}
