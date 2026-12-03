import { describe, expect, it } from 'vitest';
import { translator } from '@/i18n';
import { FACE_REGIONS, PACK_LAYER_IDS, type PlannedPointView, type StudioHead } from '../model';
import { listSentence, pointDetail, pointTitle, quantityText, regionLabel, signedNumber } from './format';
import { anatomyShown, DEFAULT_LAYER_VIEW, hasInstalledAnatomy, layerRows, statusOf } from './layerState';
import {
  clampProfileValue,
  isNeutral,
  profileTargets,
  SIMULATION_PROFILES,
  type SimulationProfile,
} from './simulationProfiles';
import { formatQuantityNumber, productLines, quantityTotals, sortPoints } from './totals';
import { readParam, withParam } from './urlState';

const t = translator('pt-BR');

function point(patch: Partial<PlannedPointView>): PlannedPointView {
  return {
    id: 'p',
    label: 'T1',
    regionId: 'glabella',
    productKind: 'toxin',
    productName: 'Toxina A',
    quantity: { value: 4, unit: 'U' },
    depth: 'intramuscular',
    technique: null,
    lotCode: null,
    anchor: { vertices: [0, 1, 2], barycentric: [0.2, 0.3, 0.5], depthMm: 3 },
    targetMuscleId: 'procerus',
    status: 'planned',
    ...patch,
  };
}

// The Smart Face Map of screen 2.
const mockupPoints = [
  point({ id: 't1', label: 'T1', quantity: { value: 4, unit: 'U' } }),
  point({ id: 't2', label: 'T2', quantity: { value: 4, unit: 'U' } }),
  point({ id: 't3', label: 'T3', quantity: { value: 2, unit: 'U' } }),
  point({ id: 't4', label: 'T4', quantity: { value: 3, unit: 'U' } }),
  point({ id: 't5', label: 'T5', quantity: { value: 2, unit: 'U' } }),
  point({
    id: 'f1',
    label: 'F1',
    productKind: 'filler',
    productName: 'AH',
    quantity: { value: 0.4, unit: 'ml' },
    lotCode: 'AH-23F9',
  }),
  point({
    id: 'f2',
    label: 'F2',
    productKind: 'filler',
    productName: 'AH',
    quantity: { value: 0.5, unit: 'ml' },
    lotCode: 'AH-23F9',
  }),
  point({
    id: 'f3',
    label: 'F3',
    productKind: 'filler',
    productName: 'AH',
    quantity: { value: 0.3, unit: 'ml' },
  }),
];

describe('Smart Face Map totals', () => {
  it('adds up the mockup: toxin 15 U, hyaluronic acid 1,2 ml', () => {
    const totals = quantityTotals(mockupPoints);
    expect(totals).toEqual([
      { kind: 'toxin', unit: 'U', value: 15, points: 5 },
      { kind: 'filler', unit: 'ml', value: 1.2, points: 3 },
    ]);
    expect(quantityText(t, totals[1]!.value, 'ml', 'pt-BR')).toBe('1,2 ml');
  });

  it('sums decimals exactly and keeps units apart', () => {
    const totals = quantityTotals([
      point({ productKind: 'filler', quantity: { value: 0.1, unit: 'ml' } }),
      point({ productKind: 'filler', quantity: { value: 0.2, unit: 'ml' } }),
      point({ productKind: 'biostimulator', quantity: { value: 1, unit: 'vial' } }),
      point({ productKind: 'other', quantity: { value: 1, unit: 'ml' } }),
      point({ productKind: 'other', quantity: { value: 2, unit: 'U' } }),
    ]);
    expect(totals.map((x) => [x.kind, x.unit, x.value])).toEqual([
      ['filler', 'ml', 0.3],
      ['biostimulator', 'vial', 1],
      ['other', 'ml', 1],
      ['other', 'U', 2],
    ]);
    expect(quantityTotals([])).toEqual([]);
  });

  it('groups products with their lots', () => {
    const lines = productLines(mockupPoints);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: 'toxin', productName: 'Toxina A', value: 15, lots: [] });
    expect(lines[1]).toMatchObject({ kind: 'filler', productName: 'AH', value: 1.2, lots: ['AH-23F9'] });
    expect(lines[1]!.pointIds).toEqual(['f1', 'f2', 'f3']);
    const unnamed = productLines([
      point({ productName: null }),
      point({ productName: 'B', id: 'b' }),
      point({ productName: 'A', id: 'a' }),
    ]);
    expect(unnamed.map((l) => l.productName)).toEqual([null, 'A', 'B']);
  });

  it('orders points by family then number', () => {
    const sorted = sortPoints([
      point({ id: 'f1', label: 'F1', productKind: 'filler' }),
      point({ id: 't10', label: 'T10' }),
      point({ id: 't2', label: 'T2' }),
      point({ id: 'tx', label: 'Tx' }),
    ]);
    expect(sorted.map((p) => p.label)).toEqual(['Tx', 'T2', 'T10', 'F1']);
  });

  it('formats quantities and texts in the locale', () => {
    expect(formatQuantityNumber(0.4, 'pt-BR')).toBe('0,4');
    expect(formatQuantityNumber(0.4, 'en')).toBe('0.4');
    expect(quantityText(t, 4, 'U', 'pt-BR')).toBe('4 U');
    expect(quantityText(t, 1, 'vial', 'pt-BR')).toBe('1 frasco');
    expect(quantityText(t, 2, 'vial', 'pt-BR')).toBe('2 frascos');
    const p = mockupPoints[5]!;
    expect(pointTitle(p, 'Lábio superior', t)).toBe('Lábio superior · AH');
    expect(pointTitle(point({ productName: null }), null, t)).toBe('Toxina');
    expect(pointDetail(p, t, 'pt-BR', () => null)).toBe('0,4 ml · intramuscular · lote AH-23F9');
    expect(pointDetail(point({}), t, 'pt-BR', (id) => (id === 'procerus' ? 'prócero' : null))).toBe(
      '4 U · intramuscular · prócero',
    );
    expect(pointDetail(point({ depth: null, targetMuscleId: 'x' }), t, 'pt-BR', () => null)).toBe('4 U');
    expect(listSentence(['a', 'b', 'c'], 'pt-BR')).toBe('a, b e c');
    expect(signedNumber(0.384, 'pt-BR')).toBe('+0,38');
    expect(signedNumber(-0.2, 'pt-BR', 1)).toBe('−0,2');
    expect(signedNumber(0.001, 'pt-BR', 2)).toBe('0,00');
  });

  it('labels every engine region in all three languages', () => {
    for (const locale of ['pt-BR', 'en', 'es'] as const) {
      const tr = translator(locale);
      for (const id of FACE_REGIONS) expect(regionLabel(tr, id)).not.toBe(`studio.region.${id}`);
    }
    expect(regionLabel(t, 'cheek_left')).toBe('Malar E');
    expect(regionLabel(t, 'custom', () => 'Região própria')).toBe('Região própria');
    expect(regionLabel(t, 'custom')).toBe('custom');
    expect(regionLabel(t, null)).toBeNull();
  });
});

describe('simulation profiles', () => {
  const all = new Set<string>(FACE_REGIONS);

  it('splits lips 1 : 1.6 and paired regions evenly', () => {
    const { targets, unavailable } = profileTargets({ lips: 1.3, malar: 1 }, all);
    expect(unavailable).toEqual([]);
    const byRegion = Object.fromEntries(targets.map((x) => [x.regionId, x.volumeMl]));
    expect(byRegion.upper_lip).toBeCloseTo(0.5);
    expect(byRegion.lower_lip).toBeCloseTo(0.8);
    expect(byRegion.cheek_left).toBeCloseTo(0.5);
    expect(byRegion.cheek_right).toBeCloseTo(0.5);
    expect(targets.reduce((s, x) => s + x.volumeMl, 0)).toBeCloseTo(2.3);
  });

  it('moves the share of a missing region to the others and reports profiles without regions', () => {
    const regions = new Set(['upper_lip', 'chin']);
    const { targets, unavailable } = profileTargets({ lips: 1, chin: 0.5, malar: 2 }, regions);
    expect(targets).toEqual([
      { regionId: 'upper_lip', volumeMl: 1 },
      { regionId: 'chin', volumeMl: 0.5 },
    ]);
    expect(unavailable).toEqual(['malar', 'jawline', 'temples', 'nasolabial']);
  });

  it('snaps and clamps slider values', () => {
    const lips = SIMULATION_PROFILES.find((p) => p.id === 'lips') as SimulationProfile;
    expect(clampProfileValue(lips, 0.33)).toBe(0.3);
    expect(clampProfileValue(lips, 9)).toBe(2);
    expect(clampProfileValue(lips, -1)).toBe(0);
    expect(clampProfileValue(lips, Number.NaN)).toBe(0);
    expect(isNeutral({})).toBe(true);
    expect(isNeutral({ lips: 0, chin: 0 })).toBe(true);
    expect(isNeutral({ chin: 0.1 })).toBe(false);
    expect(profileTargets({ chin: 0 }, all).targets).toEqual([]);
  });
});

describe('layer rows', () => {
  const head = (layers: StudioHead['layers']): StudioHead => ({
    reconstructionId: 'r',
    source: 'patient_scan',
    fidelity: 'precise',
    accuracyMm: 0.4,
    capturedAt: null,
    headUrl: '/h.glb',
    landmarksUrl: null,
    measurementsUrl: null,
    regionsUrl: null,
    regionMapUrl: null,
    layers,
    anchorsUrl: null,
  });

  it('shows packs that are not installed as unavailable, never as layers', () => {
    const rows = layerRows(head([]), {});
    for (const id of PACK_LAYER_IDS) {
      expect(rows.find((r) => r.id === id)).toMatchObject({
        status: 'not_installed',
        disabled: true,
        visible: false,
      });
    }
    // Without anatomy the skin opens opaque.
    expect(rows.find((r) => r.id === 'skin')).toMatchObject({
      status: 'available',
      visible: true,
      opacity: 100,
    });
    expect(rows.find((r) => r.id === 'planned_points')).toMatchObject({ hasOpacity: false, visible: true });
    expect(anatomyShown(rows)).toBe(false);
    expect(hasInstalledAnatomy(undefined)).toBe(false);
  });

  it('uses the mockup view when anatomy is installed, and the person’s choices over it', () => {
    const h = head([
      { id: 'muscles', status: 'installed', url: '/m.glb' },
      { id: 'veins', status: 'incompatible', url: null },
      { id: 'nerves', status: 'installed', url: null },
    ]);
    const rows = layerRows(h, { muscles: { visible: false, opacity: 50 } });
    expect(rows.find((r) => r.id === 'skin')).toMatchObject({ opacity: DEFAULT_LAYER_VIEW.skin.opacity });
    expect(rows.find((r) => r.id === 'muscles')).toMatchObject({
      status: 'installed',
      url: '/m.glb',
      visible: false,
      opacity: 50,
    });
    expect(rows.find((r) => r.id === 'veins')).toMatchObject({ status: 'incompatible', disabled: true });
    // "installed" without a file cannot be shown: treated as not installed.
    expect(statusOf(h, 'nerves')).toEqual({ status: 'not_installed', url: null });
    expect(anatomyShown(rows)).toBe(false);
    expect(anatomyShown(layerRows(h, {}))).toBe(true);
  });
});

describe('overlay URLs', () => {
  it('reads and writes one parameter, keeping the others and the hash', () => {
    expect(readParam('?aba=planning&ponto=novo', 'ponto')).toBe('novo');
    expect(readParam('', 'ponto')).toBeNull();
    expect(withParam('/pacientes/1/estudio?aba=planning#x', 'ponto', 'novo')).toBe(
      '/pacientes/1/estudio?aba=planning&ponto=novo#x',
    );
    expect(withParam('https://app.example/p?ponto=a&aba=b', 'ponto', null)).toBe(
      'https://app.example/p?aba=b',
    );
    expect(withParam('/p?ponto=a', 'ponto', null)).toBe('/p');
  });
});
