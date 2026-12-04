import { describe, expect, it } from 'vitest';
import { analyseFace, candidatesFor, proposalTiers, type EngineMeasurements } from './analysis';

const base: EngineMeasurements = {
  facialThirds: { upperMm: 58, middleMm: 55, lowerMm: 74, upperPercent: 32, middlePercent: 29, lowerPercent: 39 },
  bizygomaticWidthMm: 132.4,
  bigonialWidthMm: 104.1,
  eyebrowHeight: { rightMm: 20.1, leftMm: 21.9, differenceMm: 1.8, higherSide: 'left' },
  lipRatio: { upperMm: 6.1, lowerMm: 9.2, lowerPerUpper: 1.5 },
  nasolabialAngleDeg: 104,
  symmetry: { index: 94, meanAsymmetryMm: 1.1, regions: { cheeks: { symmetryIndex: 88, meanAsymmetryMm: 1.9 }, chin: { symmetryIndex: 96, meanAsymmetryMm: 0.5 } } },
};

describe('Face AI analysis (screen 3)', () => {
  it('reads the mockup case: long lower third, left brow higher, symmetry 94 %, wrinkles 2·1·2', () => {
    const r = analyseFace({
      basis: 'scan',
      measurements: base,
      sex: 'male',
      wrinkles: { regions: [{ id: 'glabella', grade: 2, confidence: 'ok' }, { id: 'forehead', grade: 1, confidence: 'ok' }, { id: 'periorbital_left', grade: 2, confidence: 'ok' }, { id: 'periorbital_right', grade: 1, confidence: 'low' }] },
    });
    expect(r.thirds!.deviation).toEqual({ upper: -1.3, middle: -4.3, lower: 5.7 });
    expect(r.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining(['middle_third_short', 'lower_third_long', 'global_asymmetry', 'asymmetry_cheeks', 'brow_height_difference', 'dynamic_wrinkles_glabella', 'dynamic_wrinkles_periorbital']),
    );
    expect(r.findings.find((f) => f.id === 'lower_third_long')!.severity).toBe('moderate');
    expect(r.findings.find((f) => f.id === 'brow_height_difference')).toMatchObject({ severity: 'mild', regionIds: ['brow_right'] });
    expect(r.wrinkles).toEqual({ glabella: 2, forehead: 1, periorbital: 2, lowConfidence: ['periorbital_right'] });
    expect(r.nasolabialAngle).toEqual({ deg: 104, reference: [90, 105], status: 'within' });
    expect(r.widths).toEqual({ bizygomaticMm: 132.4, bigonialMm: 104.1, ratio: 0.79 });
    expect(r.asymmetricRegions).toEqual([{ id: 'cheeks', index: 88, meanAsymmetryMm: 1.9 }]);
  });

  it('builds nested proposals: natural (toxin) ⊂ balance (mid-face, lips) ⊂ contour (chin, jaw)', () => {
    const r = analyseFace({ basis: 'scan', measurements: base, wrinkles: { regions: [{ id: 'glabella', grade: 3, confidence: 'ok' }] } });
    const tiers = proposalTiers(r.candidates);
    expect(tiers.map((t) => t.tier)).toEqual(['natural', 'balance', 'contour']);
    expect(tiers[0]!.candidates.every((c) => c.productKind === 'toxin')).toBe(true);
    expect(tiers[1]!.candidates.map((c) => c.regionId)).toEqual(expect.arrayContaining(['cheek_left', 'cheek_right']));
    expect(tiers[2]!.candidates.map((c) => c.regionId)).toEqual(expect.arrayContaining(['chin', 'jawline_left', 'jawline_right']));
    const glabella = r.candidates.find((c) => c.regionId === 'glabella')!;
    expect(glabella).toMatchObject({ productKind: 'toxin', unit: 'U', range: [12, 20], findingIds: ['dynamic_wrinkles_glabella'] });
  });

  it('falls back to the 2D photo estimate and reports what it cannot measure as null', () => {
    const r = analyseFace({ basis: 'photo_2d', photo: { thirds: { upperPercent: 33, middlePercent: 34, lowerPercent: 33 }, browHeightDifferenceMm: -0.4, browHigherSide: 'right', lipLowerPerUpper: 2.4, symmetryIndex: 97 } });
    expect(r.nasolabialAngle).toBeNull();
    expect(r.widths).toBeNull();
    expect(r.wrinkles).toBeNull();
    expect(r.brow).toEqual({ differenceMm: 0.4, higherSide: 'right' });
    expect(r.findings.map((f) => f.id)).toEqual(['upper_lip_thin']);
    expect(r.findings[0]!.severity).toBe('marked');
    expect(proposalTiers(r.candidates).map((t) => t.tier)).toEqual(['balance']);
  });

  it('grades every threshold band and every direction', () => {
    const at = (lower: number) => analyseFace({ basis: 'photos', measurements: { facialThirds: { upperMm: 1, middleMm: 1, lowerMm: 1, upperPercent: 33.3, middlePercent: 33.3, lowerPercent: lower } } }).findings;
    expect(at(33.3)).toEqual([]);
    expect(at(36.4)[0]!.severity).toBe('mild');
    expect(at(41.4)[0]!.severity).toBe('marked');
    expect(at(28)[0]).toMatchObject({ id: 'lower_third_short', severity: 'moderate' });
    const sym = (index: number) => analyseFace({ basis: 'scan', measurements: { symmetry: { index, meanAsymmetryMm: 1 } } }).findings[0]?.severity;
    expect([sym(96), sym(93), sym(88), sym(80)]).toEqual([undefined, 'mild', 'moderate', 'marked']);
    const lip = (v: number) => analyseFace({ basis: 'scan', measurements: { lipRatio: { upperMm: 1, lowerMm: v, lowerPerUpper: v } } }).findings[0];
    expect(lip(1.6)).toBeUndefined();
    expect([lip(2.0)!.severity, lip(2.2)!.severity, lip(1.2)!.id, lip(1.0)!.severity, lip(0.8)!.severity]).toEqual(['mild', 'moderate', 'upper_lip_full', 'moderate', 'marked']);
    const nl = (deg: number, sex: 'female' | 'male' | null) => analyseFace({ basis: 'scan', measurements: { nasolabialAngleDeg: deg }, sex }).findings[0];
    expect(nl(100, 'female')).toBeUndefined();
    expect(nl(90, 'female')).toMatchObject({ id: 'nasolabial_angle_below', severity: 'mild' });
    expect(nl(121, 'male')).toMatchObject({ id: 'nasolabial_angle_above', severity: 'marked' });
    expect(nl(80, null)!.severity).toBe('moderate');
    const brow = (d: number) => analyseFace({ basis: 'scan', measurements: { eyebrowHeight: { rightMm: 0, leftMm: 0, differenceMm: d, higherSide: 'right' } } }).findings[0];
    expect([brow(0.5), brow(2.5)?.severity, brow(3.5)?.regionIds]).toEqual([undefined, 'moderate', ['brow_left']]);
    const wr = (g: number) => analyseFace({ basis: 'scan', wrinkles: { regions: [{ id: 'forehead', grade: g, confidence: 'ok' }] } }).findings[0]?.severity;
    expect([wr(1), wr(2), wr(3), wr(4)]).toEqual([undefined, 'mild', 'moderate', 'marked']);
  });

  it('maps every finding family to candidates and merges findings per region', () => {
    const c = candidatesFor([
      { id: 'asymmetry_eyes', severity: 'mild', regionIds: ['periorbital_left', 'periorbital_right'], values: {} },
      { id: 'global_asymmetry', severity: 'moderate', regionIds: [], values: {} },
      { id: 'global_asymmetry', severity: 'mild', regionIds: [], values: {} },
      { id: 'lower_third_short', severity: 'mild', regionIds: ['chin'], values: {} },
      { id: 'middle_third_long', severity: 'mild', regionIds: [], values: {} },
      { id: 'dynamic_wrinkles_forehead', severity: 'mild', regionIds: ['forehead'], values: {} },
      { id: 'asymmetry_cheeks', severity: 'mild', regionIds: ['cheek_left'], values: {} },
    ]);
    expect(c.map((x) => `${x.tier}:${x.regionId}:${x.productKind}`)).toEqual([
      'natural:forehead:toxin',
      'balance:cheek_left:filler',
      'balance:periorbital_left:filler',
      'balance:periorbital_right:filler',
      'contour:cheek_left:biostimulator',
      'contour:chin:filler',
    ]);
    expect(proposalTiers([])).toEqual([]);
  });
});
