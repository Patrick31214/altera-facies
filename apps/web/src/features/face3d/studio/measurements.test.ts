import { describe, expect, it } from 'vitest';
import { ptBR } from '@/i18n/areas/studio';
import {
  measureFormat,
  measurementGroups,
  measurementTrust,
  parseMeasurements,
  SYMMETRY_REGIONS,
} from './measurements';

/** An engine `measurements.json` as `pipeline/outputs.py` writes it (photos, no profile). */
const ENGINE_DOC = {
  fidelity: 'estimated',
  source: 'patient_photos',
  unit: 'mm',
  facialThirds: {
    upperMm: 58.21,
    middleMm: 61.4,
    lowerMm: 64.05,
    upperPercent: 31.8,
    middlePercent: 33.5,
    lowerPercent: 34.7,
    upperBoundary: 'forehead_landmark',
  },
  bizygomaticWidthMm: 131.26,
  bigonialWidthMm: 98.4,
  eyebrowHeight: { rightMm: 21.3, leftMm: 22.1, differenceMm: 0.8, higherSide: 'left' },
  lipRatio: { upperMm: 7.5, lowerMm: 10.5, lowerPerUpper: 1.4, reference: '1:1.6' },
  nasolabialAngleDeg: null,
  nasolabialAngleAvailable: false,
  symmetry: {
    index: 93.4,
    meanAsymmetryMm: 1.12,
    plane: { normal: [1, 0, 0], offsetM: 0 },
    regions: {
      forehead: { meanAsymmetryMm: 0.8, maxAsymmetryMm: 2.1, symmetryIndex: 95.2 },
      jaw: { meanAsymmetryMm: 1.9, maxAsymmetryMm: 4.4, symmetryIndex: 88.1 },
      ear: { meanAsymmetryMm: 9, maxAsymmetryMm: 9, symmetryIndex: 1 },
    },
  },
  asymmetryMap: { file: 'asymmetry.f32', dtype: 'float32', unit: 'mm', perModelVertex: true },
};

const en = measureFormat('en');

describe('measurements.json', () => {
  it('reads every section of the engine document', () => {
    const m = parseMeasurements(ENGINE_DOC);
    expect(m).toMatchObject({
      fidelity: 'estimated',
      thirds: { upperMm: 58.21, lowerPercent: 34.7, upperBoundary: 'forehead_landmark' },
      bizygomaticWidthMm: 131.26,
      bigonialWidthMm: 98.4,
      brows: { rightMm: 21.3, leftMm: 22.1, higherSide: 'left' },
      lips: { upperMm: 7.5, lowerMm: 10.5, lowerPerUpper: 1.4 },
      nasolabialAngleDeg: null,
      profileMissing: true,
    });
    // Regions in the canonical order, unknown ones dropped.
    expect(m?.symmetry?.regions.map((r) => r.region)).toEqual(['forehead', 'jaw']);
  });

  it('keeps the good sections when others are malformed, and refuses what is not a millimetre report', () => {
    const m = parseMeasurements({
      ...ENGINE_DOC,
      fidelity: 'certain',
      facialThirds: { upperMm: '58' },
      bizygomaticWidthMm: Number.NaN,
      lipRatio: { upperMm: 0, lowerMm: 9 },
      nasolabialAngleDeg: 104.6,
      nasolabialAngleAvailable: true,
    });
    expect(m).toMatchObject({
      fidelity: null,
      thirds: null,
      bizygomaticWidthMm: null,
      bigonialWidthMm: 98.4,
      lips: null,
      nasolabialAngleDeg: 104.6,
    });
    expect(parseMeasurements({ ...ENGINE_DOC, unit: 'cm' })).toBeNull();
    expect(parseMeasurements({ unit: 'mm', fidelity: 'precise' })).toBeNull();
    expect(parseMeasurements(null)).toBeNull();
    expect(parseMeasurements([ENGINE_DOC])).toBeNull();
    // An angle the engine marked unavailable is never shown.
    expect(
      parseMeasurements({ ...ENGINE_DOC, nasolabialAngleDeg: 100, nasolabialAngleAvailable: false })
        ?.nasolabialAngleDeg,
    ).toBeNull();
  });

  it('derives the brow difference and the lip proportion from the two measured values', () => {
    const m = parseMeasurements({
      ...ENGINE_DOC,
      eyebrowHeight: { rightMm: 23, leftMm: 21, differenceMm: 99, higherSide: 'left' },
      lipRatio: { upperMm: 6, lowerMm: 9.6, lowerPerUpper: 7 },
    });
    expect(m?.brows).toEqual({ rightMm: 23, leftMm: 21, differenceMm: -2, higherSide: 'right' });
    expect(m?.lips?.lowerPerUpper).toBeCloseTo(1.6);
  });
});

describe('the measurements panel', () => {
  it('shows every value with its unit, top of the face to the bottom, then symmetry', () => {
    const groups = measurementGroups(parseMeasurements(ENGINE_DOC)!, en);
    expect(groups.map((g) => g.id)).toEqual(['thirds', 'widths', 'brows', 'lips', 'nose', 'symmetry']);
    const value = (group: string, row: string) =>
      groups.find((g) => g.id === group)?.rows.find((r) => r.id === row)?.value;
    expect(value('thirds', 'upper')).toBe('58.2 mm · 32%');
    expect(value('widths', 'bizygomatic')).toBe('131.3 mm');
    expect(value('widths', 'jawPerCheek')).toBe('75%');
    expect(value('brows', 'difference')).toBe('0.8 mm');
    expect(value('lips', 'ratio')).toBe('1 : 1.4');
    expect(value('symmetry', 'index')).toBe('93%');
    expect(value('symmetry', 'jaw')).toBe('88%');
    const thirds = groups.find((g) => g.id === 'thirds');
    expect(thirds?.note?.key).toBe('studio.measure.thirds.fromLandmark');
    // No profile: the nasolabial angle says why instead of a number.
    const nose = groups.find((g) => g.id === 'nose');
    expect(nose?.rows).toEqual([]);
    expect(nose?.note?.key).toBe('studio.measure.nose.needsProfile');
    const lips = groups.find((g) => g.id === 'lips')?.rows.find((r) => r.id === 'ratio');
    expect(lips?.hint).toEqual({ key: 'studio.measure.lips.reference', params: { ratio: '1 : 1.6' } });
  });

  it('formats for the reader’s locale', () => {
    const pt = measureFormat('pt-BR');
    // CLDR decides the spacing (a plain or a narrow no-break space): compare the visible text.
    const plain = (x: string) => x.replace(/\s/gu, ' ');
    expect(plain(pt.mm(62.44))).toBe('62,4 mm');
    expect(pt.decimal(1.6)).toBe('1,6');
    expect(plain(pt.degrees(104.6))).toMatch(/^105 ?°$/u);
  });

  it('calls level brows level, and leaves out what was not measured', () => {
    const groups = measurementGroups(
      parseMeasurements({
        unit: 'mm',
        eyebrowHeight: { rightMm: 20.01, leftMm: 20.03 },
        nasolabialAngleDeg: 98,
      })!,
      en,
    );
    expect(groups.map((g) => g.id)).toEqual(['brows', 'nose']);
    expect(groups[0]?.rows.find((r) => r.id === 'difference')?.hint?.key).toBe('studio.measure.brows.level');
    expect(groups[1]?.rows[0]?.value).toBe('98°');
  });

  it('always says how far to trust the numbers, from the origin of the 3D', () => {
    expect(measurementTrust('precise')).toBe('studio.measure.trust.precise');
    expect(measurementTrust('estimated')).toBe('studio.measure.trust.estimated');
    expect(measurementTrust('reference')).toBe('studio.measure.trust.reference');
    expect(measurementTrust(null)).toBe('studio.measure.trust.estimated');
  });

  it('has a label in the catalog for every key it uses', () => {
    const full = parseMeasurements({
      ...ENGINE_DOC,
      facialThirds: { ...ENGINE_DOC.facialThirds, upperBoundary: 'hairline_detected' },
      nasolabialAngleDeg: 101,
      nasolabialAngleAvailable: true,
      symmetry: {
        ...ENGINE_DOC.symmetry,
        regions: Object.fromEntries(
          SYMMETRY_REGIONS.map((r) => [r, { meanAsymmetryMm: 1, maxAsymmetryMm: 2, symmetryIndex: 90 }]),
        ),
      },
    })!;
    const keys = new Set<string>([
      'studio.measure.title',
      'studio.measure.badge',
      'studio.measure.thirds.fromLandmark',
      'studio.measure.nose.needsProfile',
    ]);
    for (const g of measurementGroups(full, en)) {
      keys.add(g.title);
      if (g.note) keys.add(g.note.key);
      for (const r of g.rows) {
        keys.add(r.label.key);
        if (r.hint) keys.add(r.hint.key);
      }
    }
    for (const hint of ['level', 'higherLeft', 'higherRight']) keys.add(`studio.measure.brows.${hint}`);
    const catalog: Record<string, string> = ptBR;
    for (const k of keys) expect(catalog[k], k).toBeTruthy();
  });
});
