import { describe, expect, it } from 'vitest';
import { catalogs } from '@/i18n';
import {
  BASES,
  DELETION_BASES,
  KINDS,
  SECTIONS,
  correctionChanges,
  deadlineTone,
  draftFrom,
  filtersQuery,
  formatBytes,
  readFilters,
  rejectionBases,
  statusTone,
  valueText,
  type Current,
} from './lib';

const PID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

const current = (over: Partial<Current> = {}): Current =>
  ({
    fullName: 'Ana Souza',
    socialName: null,
    birthDate: '1990-04-12',
    address: { country: 'BR', line1: 'Rua A, 10', line2: null, district: 'Centro', city: 'Curitiba', region: 'PR', postalCode: '80000-000' },
    contacts: [
      { id: 'c1', kind: 'phone', value: '+55 41 99999-0000', isPrimary: true },
      { id: 'c2', kind: 'email', value: 'ana@example.com', isPrimary: false },
    ],
    ...over,
  });

describe('queue filters in the URL', () => {
  it('defaults to the open requests of anyone', () => {
    const f = readFilters(new URLSearchParams(''));
    expect(f).toEqual({ status: 'open', kind: 'all', assigned: 'anyone', overdue: false, patientId: null });
    expect(filtersQuery(f)).toBe('');
  });
  it('round-trips every filter', () => {
    const q = `?situacao=closed&tipo=correction&responsavel=me&atrasados=1&paciente=${PID}`;
    const f = readFilters(new URLSearchParams(q));
    expect(f).toEqual({ status: 'closed', kind: 'correction', assigned: 'me', overdue: true, patientId: PID });
    expect(filtersQuery(f)).toBe(q);
  });
  it('ignores unknown values instead of trusting the URL', () => {
    const f = readFilters(new URLSearchParams('situacao=x&tipo=drop&responsavel=boss&atrasados=yes&paciente=1%27%20or%201'));
    expect(f).toEqual({ status: 'open', kind: 'all', assigned: 'anyone', overdue: false, patientId: null });
  });
  it('keeps "all" and "nobody"', () => {
    const f = readFilters(new URLSearchParams('situacao=all&responsavel=nobody'));
    expect(f.status).toBe('all');
    expect(f.assigned).toBe('nobody');
  });
});

describe('legal bases', () => {
  it('rejections never use a withdrawn consent', () => {
    for (const k of KINDS) expect(rejectionBases(k)).not.toContain('consent_withdrawn');
  });
  it('a deletion is never rejected as "not applicable"', () => {
    expect(rejectionBases('deletion')).not.toContain('not_applicable');
    expect(rejectionBases('correction')).toContain('not_applicable');
  });
  it('deletion bases are a subset of all bases', () => {
    for (const b of DELETION_BASES) expect(BASES).toContain(b);
  });
  it('every kind, section, status and basis has a message', () => {
    const pt = catalogs['pt-BR'] as Record<string, string>;
    for (const k of KINDS) expect(pt[`lgpd.kind.${k}`]).toBeTruthy();
    for (const s of SECTIONS) expect(pt[`lgpd.section.${s}`]).toBeTruthy();
    for (const b of BASES) expect(pt[`lgpd.basis.${b}`]).toBeTruthy();
    for (const s of ['open', 'in_review', 'completed', 'rejected', 'cancelled']) expect(pt[`lgpd.status.${s}`]).toBeTruthy();
    for (const k of KINDS) expect(pt[`lgpd.new.kindHint.${k}`]).toBeTruthy();
  });
});

describe('tones', () => {
  it('maps each status', () => {
    expect(statusTone('completed')).toBe('ok');
    expect(statusTone('rejected')).toBe('err');
    expect(statusTone('cancelled')).toBe('line');
    expect(statusTone('in_review')).toBe('warn');
    expect(statusTone('open')).toBe('neutral');
  });
  it('maps each deadline', () => {
    expect(deadlineTone('overdue')).toBe('err');
    expect(deadlineTone('due_soon')).toBe('warn');
    expect(deadlineTone('on_time')).toBe('ok');
    expect(deadlineTone('done')).toBe('line');
  });
});

describe('correction drafts', () => {
  it('starts from the current values (empty without access)', () => {
    const d = draftFrom(current());
    expect(d.fullName).toBe('Ana Souza');
    expect(d.socialName).toBe('');
    expect(d.address.city).toBe('Curitiba');
    expect(d.address.line2).toBe('');
    const empty = draftFrom(null);
    expect(empty.fullName).toBe('');
    expect(empty.address.line1).toBe('');
  });
  it('sends nothing when nothing changed', () => {
    expect(correctionChanges(current(), draftFrom(current()), 'BR')).toBeNull();
    expect(correctionChanges(null, draftFrom(null), 'BR')).toBeNull();
  });
  it('sends only the identity fields that changed, trimmed', () => {
    const d = { ...draftFrom(current()), fullName: '  Ana Souza Lima ', socialName: ' Aninha ' };
    expect(correctionChanges(current(), d, 'BR')).toEqual({ patient: { fullName: 'Ana Souza Lima', socialName: 'Aninha' } });
  });
  it('never blanks the full name and can clear optional fields', () => {
    const d = { ...draftFrom(current()), fullName: '   ', birthDate: '' };
    expect(correctionChanges(current(), d, 'BR')).toEqual({ patient: { birthDate: null } });
  });
  it('sends the whole address with its country when any part changed', () => {
    const base = draftFrom(current());
    const d = { ...base, address: { ...base.address, city: 'Londrina' } };
    expect(correctionChanges(current(), d, 'PT')).toEqual({
      patient: { address: { country: 'BR', line1: 'Rua A, 10', line2: null, district: 'Centro', city: 'Londrina', region: 'PR', postalCode: '80000-000' } },
    });
  });
  it('uses the patient country for an address typed from scratch', () => {
    const c = current({ address: null });
    const base = draftFrom(c);
    const d = { ...base, address: { ...base.address, line1: 'Av. B, 2' } };
    expect(correctionChanges(c, d, 'BR')?.patient?.address).toMatchObject({ country: 'BR', line1: 'Av. B, 2', city: null });
  });
  it('adds and removes contacts (only contacts the patient has)', () => {
    const d = { ...draftFrom(current()), addPhone: ' +55 41 98888-1111 ', addEmail: 'novo@example.com', removeContactIds: ['c2', 'unknown'] };
    expect(correctionChanges(current(), d, 'BR')).toEqual({
      addContacts: [
        { kind: 'phone', value: '+55 41 98888-1111' },
        { kind: 'email', value: 'novo@example.com' },
      ],
      removeContactIds: ['c2'],
    });
  });
  it('ignores the removal of a contact that is not there', () => {
    const d = { ...draftFrom(current()), removeContactIds: ['gone'] };
    expect(correctionChanges(current(), d, 'BR')).toBeNull();
  });
});

describe('valueText', () => {
  it('shows empty values as a dash', () => {
    expect(valueText(null)).toBe('—');
    expect(valueText(undefined)).toBe('—');
    expect(valueText('')).toBe('—');
    expect(valueText([])).toBe('—');
    expect(valueText({ country: 'BR', line1: null })).toBe('—');
  });
  it('flattens addresses (without the country) and contact lists', () => {
    expect(valueText({ country: 'BR', line1: 'Rua A', city: 'Curitiba', line2: '' })).toBe('Rua A, Curitiba');
    expect(valueText([{ id: 'x', value: '+55 41 9' }, { id: 'y', value: 'a@b.c' }])).toBe('+55 41 9; a@b.c');
  });
  it('prints scalars and drops anything else', () => {
    expect(valueText('Ana')).toBe('Ana');
    expect(valueText(3)).toBe('3');
    expect(valueText(true)).toBe('true');
    expect(valueText(Symbol('s'))).toBe('—');
  });
});

describe('formatBytes', () => {
  it('uses the right unit and the locale', () => {
    expect(formatBytes(512, 'pt-BR')).toBe('512 B');
    expect(formatBytes(1536, 'pt-BR')).toBe('1,5 KB');
    expect(formatBytes(5 * 1024 * 1024, 'en')).toBe('5 MB');
    expect(formatBytes(3 * 1024 ** 4, 'en')).toBe('3,072 GB');
  });
});
