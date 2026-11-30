/**
 * Face AI · the deterministic analysis behind screen 3 (proportions, asymmetries, the dynamic-wrinkle scale) and
 * the treatment candidates the proposals are built from. Pure functions over the face engine's outputs: the
 * measurement report of a reconstruction (3D, metric) and/or the photo and wrinkle analyses (2D). Thresholds are
 * fixed, documented constants; everything here is an estimate that the professional reviews (law 8: nothing is
 * decided here, it only reads and proposes).
 */

export type Severity = 'none' | 'mild' | 'moderate' | 'marked';
export type Basis = 'scan' | 'photos' | 'photo_2d';
export type Sex = 'female' | 'male' | null;

/** The engine's measurements.json (services/face-engine README, "Measurement report"). */
export interface EngineMeasurements {
  readonly facialThirds?: {
    readonly upperMm: number;
    readonly middleMm: number;
    readonly lowerMm: number;
    readonly upperPercent: number;
    readonly middlePercent: number;
    readonly lowerPercent: number;
    readonly upperBoundary?: string;
  };
  readonly bizygomaticWidthMm?: number;
  readonly bigonialWidthMm?: number;
  readonly eyebrowHeight?: { readonly rightMm: number; readonly leftMm: number; readonly differenceMm: number; readonly higherSide: 'left' | 'right' };
  readonly lipRatio?: { readonly upperMm: number; readonly lowerMm: number; readonly lowerPerUpper: number };
  readonly nasolabialAngleDeg?: number | null;
  readonly symmetry?: { readonly index: number; readonly meanAsymmetryMm: number; readonly regions?: Record<string, { readonly symmetryIndex: number; readonly meanAsymmetryMm: number }> };
}

/** The engine's /v1/photo-analysis "proportions" for a front photo (2D, scaled by the iris diameter). */
export interface PhotoProportions {
  readonly thirds?: { readonly upperPercent: number; readonly middlePercent: number; readonly lowerPercent: number };
  readonly browHeightDifferenceMm?: number;
  readonly browHigherSide?: 'left' | 'right';
  readonly lipLowerPerUpper?: number;
  readonly symmetryIndex?: number;
}

/** The engine's /v1/wrinkle-analysis result. */
export interface WrinkleResult {
  readonly regions: readonly { readonly id: string; readonly grade: number; readonly confidence: 'ok' | 'low' }[];
}

export const WRINKLE_REGIONS = ['glabella', 'forehead', 'periorbital'] as const;
export type WrinkleRegion = (typeof WRINKLE_REGIONS)[number];

export interface Finding {
  readonly id: string;
  readonly severity: Exclude<Severity, 'none'>;
  readonly regionIds: readonly string[];
  readonly values: Record<string, number | string>;
}

export interface Candidate {
  readonly regionId: string;
  readonly productKind: 'toxin' | 'filler' | 'biostimulator';
  /** Typical starting range shown to the professional, who decides (units for toxin, ml otherwise). */
  readonly range: readonly [number, number];
  readonly unit: 'U' | 'ml';
  readonly findingIds: readonly string[];
  /** Which proposal tier introduces it: natural (wrinkles), balance (mid-face and lips), contour (structure). */
  readonly tier: 'natural' | 'balance' | 'contour';
}

export interface FaceAnalysisReport {
  readonly version: 'face-ai-v1';
  readonly basis: Basis;
  readonly thirds: { readonly upper: number; readonly middle: number; readonly lower: number; readonly deviation: { readonly upper: number; readonly middle: number; readonly lower: number } } | null;
  readonly symmetryIndex: number | null;
  readonly asymmetricRegions: readonly { readonly id: string; readonly index: number; readonly meanAsymmetryMm: number }[];
  readonly brow: { readonly differenceMm: number; readonly higherSide: 'left' | 'right' } | null;
  readonly lips: { readonly lowerPerUpper: number; readonly reference: 1.6 } | null;
  readonly nasolabialAngle: { readonly deg: number; readonly reference: readonly [number, number]; readonly status: 'below' | 'within' | 'above' } | null;
  readonly widths: { readonly bizygomaticMm: number; readonly bigonialMm: number; readonly ratio: number } | null;
  /** Dynamic-wrinkle scale 0–4 per region (periorbital = the worse side); null without expression photos. */
  readonly wrinkles: { readonly glabella: number | null; readonly forehead: number | null; readonly periorbital: number | null; readonly lowConfidence: readonly string[] } | null;
  readonly findings: readonly Finding[];
  readonly candidates: readonly Candidate[];
}

/** One third of the face is the classic ideal; deviations in percentage points. */
export const IDEAL_THIRD = 100 / 3;
export const THIRD_THRESHOLDS = { mild: 3, moderate: 5, marked: 8 } as const;
export const SYMMETRY_THRESHOLDS = { mild: 95, moderate: 90, marked: 85 } as const;
export const BROW_THRESHOLDS_MM = { mild: 1, moderate: 2, marked: 3 } as const;
/** Lower:upper vermilion height, reference 1.6 (1:1.6); outside 1.3–1.9 is reported. */
export const LIP_RANGE = [1.3, 1.9] as const;
export const NASOLABIAL_RANGE: Record<'female' | 'male' | 'unknown', readonly [number, number]> = { female: [95, 110], male: [90, 105], unknown: [90, 110] };
export const REGION_SYMMETRY_FLAG = 90;
/** The engine's symmetry regions → the face regions of regions.json. */
export const ENGINE_SYMMETRY_REGIONS: Record<string, readonly string[]> = {
  forehead: ['forehead'],
  brows: ['brow_left', 'brow_right'],
  eyes: ['periorbital_left', 'periorbital_right'],
  nose: ['nose'],
  cheeks: ['cheek_left', 'cheek_right'],
  lips: ['upper_lip', 'lower_lip'],
  chin: ['chin'],
  jaw: ['jawline_left', 'jawline_right'],
};

const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

function severityAbove(value: number, t: { mild: number; moderate: number; marked: number }): Severity {
  if (value >= t.marked) return 'marked';
  if (value >= t.moderate) return 'moderate';
  if (value >= t.mild) return 'mild';
  return 'none';
}

function severityBelow(value: number, t: { mild: number; moderate: number; marked: number }): Severity {
  if (value < t.marked) return 'marked';
  if (value < t.moderate) return 'moderate';
  if (value < t.mild) return 'mild';
  return 'none';
}

/** Typical starting ranges (consensus literature), shown as references for the professional to adjust. */
const RANGES: Record<string, { kind: Candidate['productKind']; unit: Candidate['unit']; range: [number, number]; tier: Candidate['tier'] }> = {
  glabella: { kind: 'toxin', unit: 'U', range: [12, 20], tier: 'natural' },
  forehead: { kind: 'toxin', unit: 'U', range: [6, 12], tier: 'natural' },
  periorbital: { kind: 'toxin', unit: 'U', range: [6, 12], tier: 'natural' },
  brow: { kind: 'toxin', unit: 'U', range: [2, 4], tier: 'natural' },
  upper_lip: { kind: 'filler', unit: 'ml', range: [0.3, 0.6], tier: 'balance' },
  cheek: { kind: 'filler', unit: 'ml', range: [0.5, 1], tier: 'balance' },
  tear_trough: { kind: 'filler', unit: 'ml', range: [0.2, 0.5], tier: 'balance' },
  chin: { kind: 'filler', unit: 'ml', range: [0.5, 1.5], tier: 'contour' },
  jawline: { kind: 'filler', unit: 'ml', range: [1, 2], tier: 'contour' },
  midface_support: { kind: 'biostimulator', unit: 'ml', range: [1.5, 3], tier: 'contour' },
};

export interface AnalyseInput {
  readonly basis: Basis;
  readonly measurements?: EngineMeasurements | null;
  readonly photo?: PhotoProportions | null;
  readonly wrinkles?: WrinkleResult | null;
  readonly sex?: Sex;
}

export function analyseFace(input: AnalyseInput): FaceAnalysisReport {
  const m = input.measurements ?? null;
  const p = input.photo ?? null;
  const findings: Finding[] = [];

  // Thirds: metric 3D first, else the 2D photo estimate.
  const t = m?.facialThirds
    ? { upper: m.facialThirds.upperPercent, middle: m.facialThirds.middlePercent, lower: m.facialThirds.lowerPercent }
    : p?.thirds
      ? { upper: p.thirds.upperPercent, middle: p.thirds.middlePercent, lower: p.thirds.lowerPercent }
      : null;
  const thirds = t
    ? { ...t, deviation: { upper: round(t.upper - IDEAL_THIRD), middle: round(t.middle - IDEAL_THIRD), lower: round(t.lower - IDEAL_THIRD) } }
    : null;
  if (thirds) {
    for (const k of ['upper', 'middle', 'lower'] as const) {
      const dev = thirds.deviation[k];
      const sev = severityAbove(Math.abs(dev), THIRD_THRESHOLDS);
      if (sev !== 'none') {
        findings.push({
          id: `${k}_third_${dev > 0 ? 'long' : 'short'}`,
          severity: sev,
          regionIds: k === 'upper' ? ['forehead'] : k === 'middle' ? ['nose', 'cheek_left', 'cheek_right'] : ['chin', 'jawline_left', 'jawline_right'],
          values: { percent: t![k], deviationPp: dev },
        });
      }
    }
  }

  const symmetryIndex = m?.symmetry?.index ?? p?.symmetryIndex ?? null;
  if (symmetryIndex !== null) {
    const sev = severityBelow(symmetryIndex, SYMMETRY_THRESHOLDS);
    if (sev !== 'none') findings.push({ id: 'global_asymmetry', severity: sev, regionIds: [], values: { index: symmetryIndex } });
  }
  const asymmetricRegions = Object.entries(m?.symmetry?.regions ?? {})
    .filter(([, r]) => r.symmetryIndex < REGION_SYMMETRY_FLAG)
    .map(([id, r]) => ({ id, index: r.symmetryIndex, meanAsymmetryMm: r.meanAsymmetryMm }))
    .sort((a, b) => a.index - b.index);
  for (const r of asymmetricRegions) {
    findings.push({
      id: `asymmetry_${r.id}`,
      severity: severityBelow(r.index, { mild: REGION_SYMMETRY_FLAG, moderate: 85, marked: 80 }) as Finding['severity'],
      regionIds: ENGINE_SYMMETRY_REGIONS[r.id] ?? [r.id],
      values: { index: r.index, meanAsymmetryMm: r.meanAsymmetryMm },
    });
  }

  const browRaw = m?.eyebrowHeight
    ? { differenceMm: Math.abs(m.eyebrowHeight.differenceMm), higherSide: m.eyebrowHeight.higherSide }
    : p?.browHeightDifferenceMm !== undefined && p.browHigherSide
      ? { differenceMm: Math.abs(p.browHeightDifferenceMm), higherSide: p.browHigherSide }
      : null;
  const brow = browRaw ? { differenceMm: round(browRaw.differenceMm), higherSide: browRaw.higherSide } : null;
  if (brow) {
    const sev = severityAbove(brow.differenceMm, BROW_THRESHOLDS_MM);
    // The lower brow is the one to lift (toxin on the depressors of that side).
    if (sev !== 'none') findings.push({ id: 'brow_height_difference', severity: sev, regionIds: [brow.higherSide === 'left' ? 'brow_right' : 'brow_left'], values: { differenceMm: brow.differenceMm, higherSide: brow.higherSide } });
  }

  const lipRatio = m?.lipRatio?.lowerPerUpper ?? p?.lipLowerPerUpper ?? null;
  const lips = lipRatio !== null ? { lowerPerUpper: round(lipRatio, 2), reference: 1.6 as const } : null;
  if (lips && lips.lowerPerUpper > LIP_RANGE[1]) {
    findings.push({ id: 'upper_lip_thin', severity: lips.lowerPerUpper > 2.3 ? 'marked' : lips.lowerPerUpper > 2.1 ? 'moderate' : 'mild', regionIds: ['upper_lip'], values: { lowerPerUpper: lips.lowerPerUpper } });
  } else if (lips && lips.lowerPerUpper < LIP_RANGE[0]) {
    findings.push({ id: 'upper_lip_full', severity: lips.lowerPerUpper < 0.9 ? 'marked' : lips.lowerPerUpper < 1.1 ? 'moderate' : 'mild', regionIds: ['upper_lip'], values: { lowerPerUpper: lips.lowerPerUpper } });
  }

  const reference = NASOLABIAL_RANGE[input.sex ?? 'unknown'];
  const angle = m?.nasolabialAngleDeg ?? null;
  const nasolabialAngle =
    angle === null ? null : { deg: round(angle), reference, status: angle < reference[0] ? ('below' as const) : angle > reference[1] ? ('above' as const) : ('within' as const) };
  if (nasolabialAngle && nasolabialAngle.status !== 'within') {
    const off = nasolabialAngle.status === 'below' ? reference[0] - angle! : angle! - reference[1];
    findings.push({ id: `nasolabial_angle_${nasolabialAngle.status}`, severity: off > 15 ? 'marked' : off > 8 ? 'moderate' : 'mild', regionIds: ['nose', 'upper_lip'], values: { deg: nasolabialAngle.deg } });
  }

  const widths = m?.bizygomaticWidthMm && m.bigonialWidthMm ? { bizygomaticMm: round(m.bizygomaticWidthMm), bigonialMm: round(m.bigonialWidthMm), ratio: round(m.bigonialWidthMm / m.bizygomaticWidthMm, 2) } : null;

  let wrinkles: FaceAnalysisReport['wrinkles'] = null;
  if (input.wrinkles) {
    const grade = (id: string) => input.wrinkles!.regions.find((r) => r.id === id)?.grade ?? null;
    const peri = [grade('periorbital_left'), grade('periorbital_right'), grade('periorbital')].filter((g): g is number => g !== null);
    wrinkles = {
      glabella: grade('glabella'),
      forehead: grade('forehead'),
      periorbital: peri.length ? Math.max(...peri) : null,
      lowConfidence: input.wrinkles.regions.filter((r) => r.confidence === 'low').map((r) => r.id),
    };
    for (const region of WRINKLE_REGIONS) {
      const g = wrinkles[region];
      if (g !== null && g >= 2) {
        findings.push({ id: `dynamic_wrinkles_${region}`, severity: g >= 4 ? 'marked' : g >= 3 ? 'moderate' : 'mild', regionIds: [region], values: { grade: g } });
      }
    }
  }

  return {
    version: 'face-ai-v1',
    basis: input.basis,
    thirds,
    symmetryIndex,
    asymmetricRegions,
    brow,
    lips,
    nasolabialAngle,
    widths,
    wrinkles,
    findings,
    candidates: candidatesFor(findings),
  };
}

/** Findings → treatment candidates (one per region and product), each tagged with the tier that introduces it. */
export function candidatesFor(findings: readonly Finding[]): Candidate[] {
  const out = new Map<string, Candidate>();
  const add = (key: keyof typeof RANGES, regionId: string, findingId: string) => {
    const r = RANGES[key]!;
    const id = `${regionId}:${r.kind}`;
    const prev = out.get(id);
    out.set(id, { regionId, productKind: r.kind, unit: r.unit, range: r.range, tier: r.tier, findingIds: prev ? [...prev.findingIds, findingId] : [findingId] });
  };
  for (const f of findings) {
    if (f.id.startsWith('dynamic_wrinkles_')) add(f.regionIds[0] as keyof typeof RANGES, f.regionIds[0]!, f.id);
    else if (f.id === 'brow_height_difference') add('brow', f.regionIds[0]!, f.id);
    else if (f.id === 'upper_lip_thin') add('upper_lip', 'upper_lip', f.id);
    else if (f.id === 'lower_third_short' || f.id === 'lower_third_long') {
      add('chin', 'chin', f.id);
      if (f.severity !== 'mild') {
        add('jawline', 'jawline_left', f.id);
        add('jawline', 'jawline_right', f.id);
      }
    } else if (f.id === 'middle_third_short') {
      add('cheek', 'cheek_left', f.id);
      add('cheek', 'cheek_right', f.id);
    } else if (f.id === 'asymmetry_cheeks') for (const r of f.regionIds) add('cheek', r, f.id);
    else if (f.id === 'asymmetry_eyes') for (const r of f.regionIds) add('tear_trough', r, f.id);
    else if (f.id === 'global_asymmetry' && f.severity !== 'mild') add('midface_support', 'cheek_left', f.id);
  }
  const order = { natural: 0, balance: 1, contour: 2 } as const;
  return [...out.values()].sort((a, b) => order[a.tier] - order[b.tier] || a.regionId.localeCompare(b.regionId));
}

/** The three proposal tiers of screen 3: A natural ⊂ B balance ⊂ C contour (each adds to the previous). */
export function proposalTiers(candidates: readonly Candidate[]): { tier: Candidate['tier']; candidates: Candidate[] }[] {
  const tiers: Candidate['tier'][] = ['natural', 'balance', 'contour'];
  return tiers
    .map((tier, i) => ({ tier, candidates: candidates.filter((c) => tiers.indexOf(c.tier) <= i) }))
    .filter((t, i, all) => t.candidates.length > 0 && (i === 0 || t.candidates.length > all[i - 1]!.candidates.length));
}
