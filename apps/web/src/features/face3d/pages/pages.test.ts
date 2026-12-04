import { describe, expect, it } from 'vitest';
import { FACE_REGIONS } from '../model';
import type { ApiFaceAiTier, ApiPlannedPoint, ApiRecordDraft, ApiStudioSession, ApiStudioSource } from './apiTypes';
import { CONSENT_TEXT_VERSION, hasValidConsent, missingConsents } from './consents';
import { applicationProblems, initialApplications, planTotal } from './drafts';
import { photoOf, proposalSummary, proposalsOf, reportOf, viewState } from './faceAiData';
import { faceAiPhotos, gateFromChecks, photosReady, reconstructionPhotos, viewOfPhoto, VIEW_PHOTO } from './photoFlow';
import {
  activeSourceOf,
  decodeDisplacement,
  defaultSessionId,
  evolutionPair,
  mirrorLayers,
  pointView,
  sessionEditable,
  stableHead,
  stageKey,
  studioKind,
  studioSources,
  timelineOf,
  withQuery,
} from './studioData';
import { isLateralised, normaliseSide, suggestTreatmentRegion, TREATMENT_REGION_IDS } from './treatmentRegions';
import { parseFace3dEvent } from './face3dEvents';

describe('treatment regions', () => {
  it('has the clinical record ids', () => {
    expect(TREATMENT_REGION_IDS).toHaveLength(24);
    expect(TREATMENT_REGION_IDS).toContain('gummy_smile');
    expect(new Set(TREATMENT_REGION_IDS).size).toBe(24);
  });

  it('suggests a clinical region from every surface region except scalp and ears', () => {
    for (const r of FACE_REGIONS) {
      const s = suggestTreatmentRegion(r, 'toxin');
      if (r === 'scalp_ears') expect(s).toBeNull();
      else expect(TREATMENT_REGION_IDS).toContain(s?.regionId);
    }
    expect(suggestTreatmentRegion(null, 'toxin')).toBeNull();
    expect(suggestTreatmentRegion('unknown', 'toxin')).toBeNull();
  });

  it('depends on the product around the eyes, keeps the side, and puts midline regions on the midline', () => {
    expect(suggestTreatmentRegion('periorbital_left', 'toxin')).toEqual({ regionId: 'crows_feet', side: 'left' });
    expect(suggestTreatmentRegion('periorbital_right', 'filler')).toEqual({ regionId: 'tear_trough', side: 'right' });
    expect(suggestTreatmentRegion('cheek_right', 'filler')).toEqual({ regionId: 'malar', side: 'right' });
    expect(suggestTreatmentRegion('glabella', 'toxin')).toEqual({ regionId: 'glabella', side: 'midline' });
    expect(suggestTreatmentRegion('perioral', 'filler')).toEqual({ regionId: 'lips', side: 'midline' });
    expect(suggestTreatmentRegion('submental', 'biostimulator')).toEqual({ regionId: 'neck', side: 'midline' });
    expect(suggestTreatmentRegion('temple_left', 'filler')).toEqual({ regionId: 'temple', side: 'left' });
  });

  it('normalises sides', () => {
    expect(isLateralised('masseter')).toBe(true);
    expect(normaliseSide('glabella', 'left')).toBe('midline');
    expect(normaliseSide('malar', 'midline')).toBe('bilateral');
    expect(normaliseSide('malar', 'right')).toBe('right');
  });
});

const head = (id: string, source: ApiStudioSource['id']) => ({
  reconstructionId: id,
  source,
  fidelity: 'estimated' as const,
  accuracyMm: null,
  capturedAt: null,
  headUrl: `/h/${id}.glb`,
  landmarksUrl: null,
  measurementsUrl: null,
  regionsUrl: null,
  regionMapUrl: null,
  anchorsUrl: null,
  layers: [{ id: 'muscles' as const, status: 'not_installed' as const, url: null }],
  urlsExpireAt: '2026-11-30T12:00:00Z',
});

const source = (id: ApiStudioSource['id'], status: ApiStudioSource['status'], withHead = status === 'ready'): ApiStudioSource => ({
  id,
  status,
  reconstruction: null,
  head: withHead ? head(`${id}-r`, id) : null,
});

describe('studio data', () => {
  const sources = [
    source('patient_scan', 'not_available'),
    source('patient_photos', 'failed'),
    source('model_female', 'not_installed'),
    source('model_male', 'ready'),
  ];
  const labels = { label: (id: string) => id };

  it('maps API sources (a failed latest attempt is "no 3D from this source"; "Em breve" only when not installed)', () => {
    const s = studioSources(sources, labels);
    expect(s.map((x) => x.status)).toEqual(['not_available', 'not_available', 'not_installed', 'ready']);
    expect(s[3]?.head?.headUrl).toBe('/h/model_male-r.glb');
    expect(s[0]?.head).toBeUndefined();
  });

  it('a focused head replaces its source', () => {
    const s = studioSources(sources, labels, { source: 'patient_photos', head: head('focus', 'patient_photos') });
    expect(s[1]).toMatchObject({ status: 'ready', head: { reconstructionId: 'focus' } });
  });

  it('chooses the active source', () => {
    const s = studioSources(sources, labels);
    expect(activeSourceOf(s, null)).toBe('model_male');
    expect(activeSourceOf(s, 'model_female')).toBe('model_female');
    expect(activeSourceOf(s, 'nonsense')).toBe('model_male');
    const withScan = studioSources([source('patient_scan', 'ready'), ...sources.slice(1)], labels);
    expect(activeSourceOf(withScan, null)).toBe('patient_scan');
  });

  const sessions: ApiStudioSession[] = [
    { id: 's1', number: 1, startsAt: '2026-03-12T13:00:00Z', status: 'completed', procedureSummary: null },
    { id: 's2', number: 2, startsAt: '2026-06-10T13:00:00Z', status: 'cancelled', procedureSummary: null },
    { id: 's3', number: 3, startsAt: '2026-12-10T13:00:00Z', status: 'scheduled', procedureSummary: null },
  ];
  const now = new Date('2026-11-30T12:00:00Z');

  it('picks the session in progress, else the next scheduled, else the latest', () => {
    expect(defaultSessionId(sessions, now)).toBe('s3');
    expect(defaultSessionId([...sessions, { id: 's4', number: 4, startsAt: '2026-11-30T09:00:00Z', status: 'in_progress', procedureSummary: null }], now)).toBe('s4');
    expect(defaultSessionId(sessions.slice(0, 2), now)).toBe('s1');
    expect(defaultSessionId([], now)).toBeNull();
    expect(sessionEditable(sessions[2])).toBe(true);
    expect(sessionEditable(sessions[0])).toBe(false);
  });

  it('builds the timeline without cancelled sessions', () => {
    const items = timelineOf(sessions, 's3', now, (s) => `S${s.number}`, (s) => `?sessao=${s.id}`);
    expect(items).toEqual([
      { id: 's1', label: 'S1', state: 'done', href: '?sessao=s1' },
      { id: 's3', label: 'S3', state: 'current', href: '?sessao=s3' },
    ]);
  });

  it('maps planned points (unknown product families show as "other")', () => {
    const p: ApiPlannedPoint = {
      id: 'p1',
      label: 'S1',
      regionId: 'malar',
      side: 'left',
      productKind: 'skinbooster',
      productId: null,
      productName: 'Booster',
      quantity: { value: 1, unit: 'ml' },
      depth: null,
      technique: null,
      sites: [],
      targetMuscleId: null,
      plannedBy: 'Dra. A',
      lotId: null,
      lotCode: null,
      notes: null,
      anchor: { vertices: [1, 2, 3], barycentric: [0.2, 0.3, 0.5], depthMm: 2 },
      reconstructionId: null,
      status: 'planned',
      appliedRecordId: null,
      sessionId: 's3',
      createdAt: '2026-11-30T10:00:00Z',
    };
    expect(pointView(p)).toMatchObject({ productKind: 'other', side: 'left', anchor: { vertices: [1, 2, 3], depthMm: 2 } });
    expect(studioKind('toxin')).toBe('toxin');
  });

  it('decodes the evolution displacement (little-endian float32, NaN kept)', () => {
    const values = new Float32Array([0.5, -1.25, Number.NaN, 2]);
    const b64 = Buffer.from(values.buffer).toString('base64');
    const out = decodeDisplacement(b64);
    expect(out).toHaveLength(4);
    expect(out[0]).toBe(0.5);
    expect(out[1]).toBe(-1.25);
    expect(Number.isNaN(out[2])).toBe(true);
    expect(out[3]).toBe(2);
  });

  it('edits the query string and keeps the other parameters', () => {
    expect(withQuery('aba=planning&sessao=s1', { sessao: 's2', ponto: null })).toBe('?aba=planning&sessao=s2');
    expect(withQuery('a=1', { a: null })).toBe('');
  });

  it('chooses the Beauty Evolution pair', () => {
    const heads = [
      { id: 'c', createdAt: '2026-10-01T00:00:00Z' },
      { id: 'a', createdAt: '2026-03-01T00:00:00Z' },
      { id: 'b', createdAt: '2026-06-01T00:00:00Z' },
    ];
    expect(evolutionPair(heads, null, null)).toEqual({ base: heads[1], compare: heads[0] });
    expect(evolutionPair(heads, 'b', 'c')).toEqual({ base: heads[2], compare: heads[0] });
    expect(evolutionPair(heads, 'b', 'b')).toEqual({ base: heads[1], compare: heads[0] });
    expect(evolutionPair(heads.slice(0, 1), null, null)).toBeNull();
  });

  it('keeps the same head across refreshes while its signed URLs stay valid', () => {
    const cache = new Map<string, { reconstructionId: string; urlsExpireAt: string; headUrl: string }>();
    const first = { reconstructionId: 'r', urlsExpireAt: '2026-11-30T12:10:00Z', headUrl: '/a' };
    const again = { reconstructionId: 'r', urlsExpireAt: '2026-11-30T12:20:00Z', headUrl: '/b' };
    expect(stableHead(cache, first, Date.parse('2026-11-30T12:00:00Z'))).toBe(first);
    expect(stableHead(cache, again, Date.parse('2026-11-30T12:05:00Z'))).toBe(first);
    // Close to expiry: the newly signed head replaces it.
    expect(stableHead(cache, again, Date.parse('2026-11-30T12:09:00Z'))).toBe(again);
    expect(stableHead(cache, null, 0)).toBeNull();
  });

  it('labels engine stages and falls back to the state', () => {
    expect(stageKey('running', 'fitting')).toBe('face3dPages.stage.fitting');
    expect(stageKey('queued', 'engine_restarted')).toBe('face3dPages.stage.queued');
    expect(stageKey('weird', null)).toBe('face3dPages.stage.running');
  });

  it('builds the mirror layers from the installed web packs only', () => {
    const layers = mirrorLayers([
      { layerId: 'muscles', status: 'installed', downloadURL: 'https://x/m.zip' },
      { layerId: 'nerves', status: 'installed', downloadURL: null },
      { layerId: 'veins', status: 'not_installed' },
    ]);
    expect(layers.find((l) => l.id === 'muscles')).toEqual({ id: 'muscles', status: 'installed', packUrl: 'https://x/m.zip' });
    expect(layers.find((l) => l.id === 'nerves')).toEqual({ id: 'nerves', status: 'not_installed' });
    expect(layers.some((l) => l.id === 'skin' || l.id === 'planned_points')).toBe(false);
  });
});

describe('photo flows', () => {
  it('maps capture views to angles and expressions and back', () => {
    expect(VIEW_PHOTO.raise_brows).toEqual({ angle: 'front', expression: 'raised_brows' });
    for (const view of Object.keys(VIEW_PHOTO) as (keyof typeof VIEW_PHOTO)[]) expect(viewOfPhoto(VIEW_PHOTO[view])).toBe(view);
    expect(viewOfPhoto({ angle: 'left_profile', expression: 'neutral' })).toBeNull();
  });

  it('needs the front photo for the 3D', () => {
    expect(reconstructionPhotos({ left_45: 'l' })).toBeNull();
    expect(reconstructionPhotos({ front: 'f', right_45: 'r' })).toEqual({ front: 'f', right: 'r' });
    expect(reconstructionPhotos({ front: 'f', left_45: 'l', right_45: 'r' })).toEqual({ front: 'f', left: 'l', right: 'r' });
  });

  it('maps Photo AI results to the capture views', () => {
    const gate = gateFromChecks(
      [
        { photoId: 'p1', view: 'front', passed: false, checks: [{ id: 'sharpness', ok: false, value: 0.1, target: '>0.4', message: 'Foto tremida' }], pose: null, imageSize: [1, 1], alignment: null },
        { photoId: 'zz', view: 'front', passed: true, checks: [], pose: null, imageSize: [1, 1], alignment: null },
      ],
      new Map([['p1', 'front']]),
    );
    expect(gate).toEqual([{ view: 'front', passed: false, checks: [{ id: 'sharpness', ok: false, message: 'Foto tremida' }] }]);
  });

  it('waits for the security scan of every photo and reports refusals', () => {
    expect(photosReady(['a', 'b'], [{ id: 'a', status: 'available' }, { id: 'b', status: 'processing' }])).toEqual({ ready: false, refused: [] });
    expect(photosReady(['a'], [{ id: 'a', status: 'available' }])).toEqual({ ready: true, refused: [] });
    expect(photosReady(['a'], [{ id: 'a', status: 'quarantined' }]).refused).toEqual(['a']);
  });

  it('picks the latest available photo of each Face AI input', () => {
    const photos = [
      { id: 'f2', angle: 'front' as const, expression: 'neutral' as const, status: 'processing' as const },
      { id: 'f1', angle: 'front' as const, expression: 'neutral' as const, status: 'available' as const },
      { id: 's1', angle: 'front' as const, expression: 'smile' as const, status: 'available' as const },
      { id: 'q1', angle: 'front' as const, expression: 'squint' as const, status: 'available' as const },
    ];
    expect(faceAiPhotos(photos)).toEqual({ front: 'f1', smile: 's1', squint: 'q1' });
    expect(faceAiPhotos(photos.slice(2))).toBeNull();
  });
});

describe('consents', () => {
  const rows = [
    { purpose: 'photo_capture', grantedAt: '2026-01-01T00:00:00Z', revokedAt: null },
    { purpose: 'face_capture', grantedAt: '2026-01-01T00:00:00Z', revokedAt: '2026-06-01T00:00:00Z' },
  ];
  it('knows which consents are in force', () => {
    const now = new Date('2026-11-30T00:00:00Z');
    expect(hasValidConsent(rows, 'photo_capture', now)).toBe(true);
    expect(hasValidConsent(rows, 'face_capture', now)).toBe(false);
    expect(hasValidConsent(rows, 'face_capture', new Date('2026-03-01T00:00:00Z'))).toBe(true);
    expect(missingConsents(rows, ['photo_capture', 'face_capture'], now)).toEqual(['face_capture']);
    expect(missingConsents(null, ['explanation_video'])).toEqual(['explanation_video']);
    for (const v of Object.values(CONSENT_TEXT_VERSION)) expect(v.length).toBeLessThanOrEqual(40);
  });
});

describe('Face AI', () => {
  const text = {
    kind: (k: string) => k,
    region: (id: string) => id,
    range: (min: number, max: number, unit: string) => `${min}-${max} ${unit}`,
  };
  const tier = (t: ApiFaceAiTier['tier'], candidates: ApiFaceAiTier['candidates']): ApiFaceAiTier => ({ tier: t, candidates });

  it('summarises a proposal: toxin together, fillers per treatment region (both sides together)', () => {
    const lines = proposalSummary(
      [
        { regionId: 'glabella', productKind: 'toxin', range: [10, 20], unit: 'U', findingIds: [], tier: 'balance' },
        { regionId: 'forehead', productKind: 'toxin', range: [6, 10], unit: 'U', findingIds: [], tier: 'balance' },
        { regionId: 'cheek_left', productKind: 'filler', range: [0.4, 0.6], unit: 'ml', findingIds: [], tier: 'balance' },
        { regionId: 'cheek_right', productKind: 'filler', range: [0.4, 0.6], unit: 'ml', findingIds: [], tier: 'balance' },
      ],
      text,
    );
    expect(lines).toEqual(['toxin 16-30 U', 'filler · malar 0.8-1.2 ml']);
  });

  it('orders proposals A, B, C without prices', () => {
    const p = proposalsOf([tier('contour', []), tier('natural', [])], text);
    expect(p.map((x) => x.tier)).toEqual(['natural', 'contour']);
    expect(p[0]?.price).toBeNull();
  });

  it('reads the report, the photo and the state', () => {
    expect(reportOf(null)).toBeNull();
    expect(reportOf({ basis: 'other' })).toBeNull();
    expect(reportOf({ basis: 'photos', symmetryIndex: 94 })).toMatchObject({ basis: 'photos', symmetryIndex: 94, thirds: null });
    expect(photoOf({ photoId: 'p', url: '/u', urlExpiresAt: '', imageSize: [640, 480], landmarks: [[1, 2]], passed: true })).toEqual({ url: '/u', width: 640, height: 480, landmarks: [[1, 2]] });
    const ref = { id: 'a', kind: 'face_ai' as const, state: 'failed' as const, errorCode: null, createdAt: '', finishedAt: null };
    expect(viewState({ active: null, analysis: ref, report: null })).toBe('failed');
    expect(viewState({ active: { ...ref, state: 'running' }, analysis: null, report: null })).toBe('running');
    expect(viewState({ active: null, analysis: null, report: null })).toBe('empty');
    expect(viewState({ active: null, analysis: { ...ref, state: 'succeeded' }, report: { basis: 'scan' } })).toBe('ready');
  });
});

describe('review drafts', () => {
  const product = { id: 'tox', kind: 'toxin' as const, name: 'Toxina A', manufacturer: null, registration: null, stockUnit: 'U' as const, quantityPerPackage: 100, openedStabilityHours: null, minStockPackages: 0, reorderPackages: 0, substances: [], active: true };
  const lot = { id: 'lot1', code: 'TX-1', productId: 'tox', productName: 'Toxina A', productKind: 'toxin' as const, remaining: { value: 80, unit: 'U' as const }, packages: 1, location: null, expiresAt: '2027-06-30T00:00:00Z' };
  const draft: ApiRecordDraft = {
    sessionId: 's',
    patientId: 'p',
    applications: [
      { id: 'a1', productKind: 'toxin', productName: 'Toxina A', region: { id: 'glabella', side: 'midline' }, quantity: { value: 4, unit: 'U' }, lot: { code: 'TX-1', productId: 'tox', productName: 'Toxina A', productKind: 'toxin' }, depth: null, technique: null },
      { id: 'a2', productKind: 'filler', productName: null, region: { id: 'malar', side: 'left' }, quantity: { value: 0.5, unit: 'ml' }, lot: null, depth: 'Supraperiosteal', technique: null },
    ],
  };

  it('resolves product and lot from the catalogue and flags what is missing (lots are mandatory)', () => {
    const apps = initialApplications(draft, [product], [lot]);
    expect(apps[0]).toMatchObject({ productId: 'tox', lotId: 'lot1', quantity: 4, regionId: 'glabella' });
    expect(applicationProblems(apps[0]!)).toEqual([]);
    expect(applicationProblems(apps[1]!)).toEqual(['product', 'lot']);
    expect(applicationProblems({ ...apps[0]!, quantity: 0 })).toEqual(['quantity']);
  });

  it('totals the plan', () => {
    expect(planTotal([{ priceCents: 1000 }, { priceCents: null }, { priceCents: 250 }])).toBe(1250);
  });
});

describe('realtime events of the 3D topic', () => {
  it('parses the events and ignores malformed ones', () => {
    expect(parseFace3dEvent({ type: 'face3d.reconstruction.progress', data: { reconstructionId: 'r', state: 'running', stage: 'fitting', progress: 0.4 } })).toEqual({
      type: 'face3d.reconstruction.progress',
      reconstructionId: 'r',
      state: 'running',
      stage: 'fitting',
      progress: 0.4,
    });
    expect(parseFace3dEvent({ type: 'face3d.reconstruction.finished', data: { reconstructionId: 'r', state: 'failed', errorCode: 'x' } })).toMatchObject({ errorCode: 'x' });
    expect(parseFace3dEvent({ type: 'face3d.analysis.finished', data: { analysisId: 'a', patientId: 'p', kind: 'photo_check', state: 'succeeded' } })).toMatchObject({ patientId: 'p', kind: 'photo_check' });
    expect(parseFace3dEvent({ type: 'face3d.reconstruction.progress', data: {} })).toBeNull();
    expect(parseFace3dEvent({ type: 'other', data: {} })).toBeNull();
  });
});
