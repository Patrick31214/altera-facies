import { describe, expect, it } from 'vitest';
import {
  alignTransform,
  CAPTURE_SLOTS,
  defaultComparison,
  EMPTY_FILTERS,
  evolutionHref,
  filledSlots,
  filtersActive,
  guideFor,
  guidedCaptureHref,
  missingRequiredSlots,
  nextSlot,
  orderPairs,
  parsePhotoFilters,
  photoCaptureHref,
  photoCompareHref,
  photoFiltersApi,
  photoFiltersQuery,
  photoViewerHref,
  sessionsWithPhotos,
  slotKey,
} from './logic';
import type { Photo } from './types';

const P = '0f8e3c1a-1b2c-4d3e-8f4a-5b6c7d8e9f00';
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';

const photo = (over: Partial<Photo>): Photo =>
  ({ id: 'p', sessionId: S1, takenAt: '2026-11-02T10:00:00Z', angle: 'front', expression: 'neutral', status: 'available', archivedAt: null, ...over }) as Photo;

describe('standard capture sequence', () => {
  it('has front and both 45° as required, profiles recommended, expressions optional', () => {
    expect(CAPTURE_SLOTS.filter((s) => s.need === 'required').map(slotKey)).toEqual(['front:neutral', 'left_45:neutral', 'right_45:neutral']);
    expect(CAPTURE_SLOTS.filter((s) => s.need === 'recommended').map((s) => s.angle)).toEqual(['left_profile', 'right_profile']);
    expect(CAPTURE_SLOTS.filter((s) => s.need === 'optional').every((s) => s.angle === 'front' && s.expression !== 'neutral')).toBe(true);
    expect(new Set(CAPTURE_SLOTS.map(slotKey)).size).toBe(CAPTURE_SLOTS.length);
  });

  it('fills each slot with its newest usable photo', () => {
    const filled = filledSlots([
      photo({ id: 'old', takenAt: '2026-11-02T10:00:00Z' }),
      photo({ id: 'new', takenAt: '2026-11-02T10:05:00Z' }),
      photo({ id: 'older', takenAt: '2026-11-02T09:00:00Z' }),
      photo({ id: 'arch', angle: 'left_45', archivedAt: '2026-11-02T11:00:00Z' }),
      photo({ id: 'rej', angle: 'right_45', status: 'rejected' }),
      photo({ id: 'q', angle: 'right_45', status: 'quarantined' }),
      photo({ id: 'proc', angle: 'left_profile', status: 'processing' }),
    ]);
    expect(Object.fromEntries(filled)).toEqual({ 'front:neutral': 'new', 'left_profile:neutral': 'proc' });
    expect(missingRequiredSlots(filled).map((s) => s.angle)).toEqual(['left_45', 'right_45']);
    expect(nextSlot(filled)).toMatchObject({ angle: 'left_45' });
    expect(nextSlot(new Map(CAPTURE_SLOTS.map((s) => [slotKey(s), 'x'])))).toBeNull();
  });

  it('draws the guide where the angle puts the face', () => {
    expect(guideFor('front').midline).toBe(50);
    expect(guideFor('left_45').midline!).toBeLessThan(50);
    expect(guideFor('right_45').midline!).toBeGreaterThan(50);
    expect(guideFor('left_profile').midline!).toBeLessThan(guideFor('left_45').midline!);
    expect(guideFor('right_profile').midline!).toBeGreaterThan(guideFor('right_45').midline!);
    expect(guideFor('other').midline).toBeNull();
  });
});

describe('links', () => {
  it('goes straight to each place', () => {
    expect(photoCaptureHref(P)).toBe(`/pacientes/${P}/fotos/nova`);
    expect(photoCaptureHref(P, S1)).toBe(`/pacientes/${P}/fotos/nova?sessao=${S1}`);
    expect(photoCompareHref(P, null, null)).toBe(`/pacientes/${P}/fotos/comparar`);
    expect(photoCompareHref(P, S1, S2)).toBe(`/pacientes/${P}/fotos/comparar?antes=${S1}&depois=${S2}`);
    expect(photoCompareHref(P, null, S2)).toBe(`/pacientes/${P}/fotos/comparar?depois=${S2}`);
    expect(photoViewerHref(P, 'x')).toBe(`/pacientes/${P}/fotos/x`);
    expect(guidedCaptureHref(P, S1)).toBe(`/face-ai/${P}/fotos?sessao=${S1}`);
    expect(guidedCaptureHref(P)).toBe(`/face-ai/${P}/fotos`);
    expect(evolutionHref(P)).toBe(`/estudio-3d/${P}?aba=evolution`);
  });
});

describe('/fotos filters', () => {
  const q = (s: string) => new URLSearchParams(s);
  it('reads valid filters and ignores invalid ones', () => {
    expect(parsePhotoFilters(q(`de=2026-10-01&ate=2026-11-30&tipo=standardized&angulo=left_45&paciente=${P}`))).toEqual({ from: '2026-10-01', to: '2026-11-30', kind: 'standardized', angle: 'left_45', patientId: P });
    expect(parsePhotoFilters(q('de=2026-02-30&ate=ontem&tipo=selfie&angulo=up&paciente=123'))).toEqual(EMPTY_FILTERS);
    expect(parsePhotoFilters(q(''))).toEqual(EMPTY_FILTERS);
  });
  it('swaps a reversed period', () => {
    expect(parsePhotoFilters(q('de=2026-11-30&ate=2026-10-01'))).toMatchObject({ from: '2026-10-01', to: '2026-11-30' });
  });
  it('writes the query and the API input without empty values', () => {
    const f = { ...EMPTY_FILTERS, from: '2026-10-01', angle: 'front' as const };
    expect(photoFiltersQuery(f)).toBe('?de=2026-10-01&angulo=front');
    expect(photoFiltersQuery(EMPTY_FILTERS)).toBe('');
    expect(photoFiltersQuery({ from: '2026-10-01', to: '2026-10-31', kind: 'clinical', angle: null, patientId: P })).toBe(`?de=2026-10-01&ate=2026-10-31&tipo=clinical&paciente=${P}`);
    expect(photoFiltersApi(f)).toEqual({ from: '2026-10-01', angle: 'front' });
    expect(photoFiltersApi({ from: null, to: '2026-10-31', kind: 'incident', angle: null, patientId: P })).toEqual({ to: '2026-10-31', kind: 'incident', patientId: P });
    expect(filtersActive(EMPTY_FILTERS)).toBe(false);
    expect(filtersActive(f)).toBe(true);
    expect(parsePhotoFilters(q(photoFiltersQuery(f).slice(1)))).toEqual(f);
  });
});

describe('before and after', () => {
  const photos = [
    photo({ sessionId: S3, takenAt: '2026-11-20T10:00:00Z' }),
    photo({ sessionId: S3, takenAt: '2026-11-20T10:02:00Z' }),
    photo({ sessionId: S2, takenAt: '2026-10-01T10:00:00Z' }),
    photo({ sessionId: S1, takenAt: '2026-08-01T10:00:00Z' }),
    photo({ sessionId: S1, takenAt: '2026-07-31T10:00:00Z' }),
    photo({ sessionId: null }),
    photo({ sessionId: S2, archivedAt: '2026-10-02T10:00:00Z' }),
    photo({ sessionId: S2, status: 'processing' }),
  ];

  it('lists the sessions with available photos, newest first', () => {
    expect(sessionsWithPhotos(photos)).toEqual([
      { sessionId: S3, firstTakenAt: '2026-11-20T10:00:00Z', lastTakenAt: '2026-11-20T10:02:00Z', count: 2 },
      { sessionId: S2, firstTakenAt: '2026-10-01T10:00:00Z', lastTakenAt: '2026-10-01T10:00:00Z', count: 1 },
      { sessionId: S1, firstTakenAt: '2026-07-31T10:00:00Z', lastTakenAt: '2026-08-01T10:00:00Z', count: 2 },
    ]);
  });

  it('defaults to the first session against the newest, and honours the link', () => {
    const c = sessionsWithPhotos(photos);
    expect(defaultComparison(c, null, null)).toEqual({ before: S1, after: S3 });
    expect(defaultComparison(c, null, S2)).toEqual({ before: S1, after: S2 });
    expect(defaultComparison(c, S2, S3)).toEqual({ before: S2, after: S3 });
    expect(defaultComparison(c, S3, null)).toEqual({ before: S3, after: S2 });
    expect(defaultComparison(c, S1, S1)).toEqual({ before: S2, after: S1 });
    expect(defaultComparison(c, 'gone', 'gone')).toEqual({ before: S1, after: S3 });
    expect(defaultComparison(c.slice(0, 1), null, null)).toBeNull();
    expect(defaultComparison([], null, null)).toBeNull();
  });

  it('orders pairs as the standard sequence, others last', () => {
    const pairs = [
      { angle: 'top', expression: 'neutral' },
      { angle: 'front', expression: 'smile' },
      { angle: 'left_45', expression: 'neutral' },
      { angle: 'front', expression: 'neutral' },
    ];
    expect(orderPairs(pairs).map(slotKey)).toEqual(['front:neutral', 'left_45:neutral', 'front:smile', 'top:neutral']);
  });

  it('maps Photo AI’s alignment to a CSS transform at the box’s scale', () => {
    expect(alignTransform([1, 0, 0, 0, 1, 0], [1024, 1280], 512)).toBe('matrix(0.5, 0, 0, 0.5, 0, 0)');
    // x' = a·x + b·y + c, y' = d·x + e·y + f  →  CSS matrix(a, d, b, e, c, f)
    expect(alignTransform([0.9, -0.1, 12, 0.1, 0.9, -8], [1024, 1280], 1024)).toBe('matrix(0.9, 0.1, -0.1, 0.9, 12, -8)');
    expect(alignTransform([1, 0, 0], [1024, 1280], 512)).toBeNull();
    expect(alignTransform([1, 0, 0, 0, Number.NaN, 0], [1024, 1280], 512)).toBeNull();
    expect(alignTransform([1, 0, 0, 0, 1, 0], [0, 0], 512)).toBeNull();
    expect(alignTransform([1, 0, 0, 0, 1, 0], [], 512)).toBeNull();
    expect(alignTransform([1, 0, 0, 0, 1, 0], [1024, 1280], 0)).toBeNull();
  });
});
