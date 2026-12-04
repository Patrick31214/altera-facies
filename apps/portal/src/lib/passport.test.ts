import { describe, expect, it } from 'vitest';
import { translator } from '@/i18n';
import {
  accessCodeValid,
  entryLine,
  entryLots,
  formatCalendarDate,
  formatQuantity,
  linkTone,
  sectionsText,
  upsertLink,
  validityLabel,
  validityOptions,
  validityParts,
  type PassportEntry,
  type PassportLink,
} from './passport';

const t = translator('pt-BR');

const entry = (over: Partial<PassportEntry> = {}): PassportEntry => ({
  id: 'e1',
  sessionNumber: 3,
  date: '2026-11-10T13:00:00.000Z',
  clinicName: 'Clínica Aurora',
  professionalName: 'Dra. Ana',
  procedure: 'Harmonização',
  signed: true,
  areas: [
    { regionId: 'glabella', label: 'Glabela', side: 'midline' },
    { regionId: 'forehead', label: 'Testa', side: 'midline' },
    { regionId: 'glabella', label: 'Glabela', side: 'midline' },
  ],
  applications: [
    { productKind: 'toxin', productName: 'Botox', brand: 'Allergan', lotCode: 'C1234', expiresOn: '2027-05-01', quantity: 20, unit: 'U', regionId: 'glabella', regionLabel: 'Glabela', side: 'midline', depth: null, technique: null },
    { productKind: 'toxin', productName: 'Botox', brand: 'Allergan', lotCode: 'C1234', expiresOn: '2027-05-01', quantity: 10, unit: 'U', regionId: 'forehead', regionLabel: 'Testa', side: 'midline', depth: null, technique: null },
    { productKind: 'hyaluronidase', productName: null, brand: null, lotCode: 'H9', expiresOn: null, quantity: 0.5, unit: 'ml', regionId: 'forehead', regionLabel: 'Testa', side: 'left', depth: null, technique: null },
  ],
  ...over,
});

const link = (id: string, createdAt: string, over: Partial<PassportLink> = {}): PassportLink => ({
  id,
  status: 'active',
  sections: ['procedures'],
  expiresAt: '2026-12-10T00:00:00.000Z',
  recipientLabel: null,
  hasAccessCode: false,
  createdAt,
  createdVia: 'portal',
  createdByName: null,
  creationReason: null,
  revokedAt: null,
  revokedVia: null,
  revocationReason: null,
  viewCount: 0,
  lastViewedAt: null,
  recentViews: [],
  ...over,
});

describe('Passport helpers (portal)', () => {
  it('offers validities under the clinic maximum, always including its default', () => {
    expect(validityOptions(720, 168)).toEqual([1, 24, 72, 168, 720]);
    expect(validityOptions(2160, 48)).toEqual([1, 24, 48, 72, 168, 720, 2160]);
    expect(validityOptions(12, 6)).toEqual([1, 6]);
    expect(validityOptions(48, 100)).toEqual([1, 24]);
    expect(validityOptions(0, 0)).toEqual([1]);
  });

  it('labels validities in hours and days', () => {
    expect(validityParts(72)).toEqual({ unit: 'days', n: 3 });
    expect(validityParts(5)).toEqual({ unit: 'hours', n: 5 });
    expect(validityLabel(t, 1)).toBe('1 hora');
    expect(validityLabel(t, 6)).toBe('6 horas');
    expect(validityLabel(t, 24)).toBe('1 dia');
    expect(validityLabel(t, 168, 168)).toBe('7 dias (padrão)');
  });

  it('reads link states and access codes', () => {
    expect(linkTone('active')).toBe('ok');
    expect(linkTone('expired')).toBe('line');
    expect(linkTone('revoked')).toBe('err');
    expect(accessCodeValid('ab12')).toBe(true);
    expect(accessCodeValid('AB-12 34')).toBe(true);
    expect(accessCodeValid('abc')).toBe(false);
    expect(accessCodeValid('ABCDEFGHIJKLM')).toBe(false);
    expect(accessCodeValid('ab!12')).toBe(false);
  });

  it('summarises a session: products (or kinds), areas and lots without repeats', () => {
    const kind = (k: string) => t(`passport.kind.${k as 'toxin'}`);
    expect(entryLine(entry(), kind)).toBe('Botox, Hialuronidase · Glabela, Testa');
    expect(entryLots(entry())).toEqual(['C1234', 'H9']);
    expect(entryLine(entry({ applications: [], areas: [] }), kind)).toBe('Harmonização');
    expect(entryLine(entry({ applications: [], areas: [], procedure: null }), kind)).toBe('');
    expect(entryLots(entry({ applications: [] }))).toEqual([]);
  });

  it('formats sections, calendar days and quantities in the patient language', () => {
    expect(sectionsText(t, ['photos', 'procedures'])).toBe('Tratamentos, Fotos');
    expect(formatCalendarDate('2027-05-01', 'pt-BR')).toBe('01/05/2027');
    expect(formatCalendarDate('2027-05-01', 'en')).toBe('05/01/2027');
    expect(formatQuantity(0.5, 'pt-BR')).toBe('0,5');
    expect(formatQuantity(20, 'en')).toBe('20');
  });

  it('keeps the links list newest first when one is created or changed', () => {
    const a = link('a', '2026-12-01T10:00:00.000Z');
    const b = link('b', '2026-12-02T10:00:00.000Z');
    expect(upsertLink([a], b).map((l) => l.id)).toEqual(['b', 'a']);
    const revoked = upsertLink([b, a], { ...a, status: 'revoked' });
    expect(revoked.map((l) => [l.id, l.status])).toEqual([
      ['b', 'active'],
      ['a', 'revoked'],
    ]);
  });
});
