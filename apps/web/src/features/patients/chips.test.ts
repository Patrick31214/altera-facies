import { describe, expect, it } from 'vitest';
import { messagesTranslator, messagesFor } from '@/i18n';
import { answerText } from './answerText';
import { headerChips } from './chips';
import type { AnamnesisOverview, AnamnesisQuestion, Patient } from './types';

const t = messagesTranslator(messagesFor('pt-BR'));
const patient = (over: Partial<Patient> = {}) => ({ alerts: [], consents: [], ...over }) as unknown as Patient;
const overview = (flags: Record<string, boolean> | null): AnamnesisOverview =>
  ({ current: flags ? { flags } : null, draft: null, items: [], nextCursor: null }) as unknown as AnamnesisOverview;

describe('header chips (screen 4)', () => {
  it('shows only what the completed anamnesis answered, warnings and all-clear alike', () => {
    const chips = headerChips(t, patient(), overview({ allergies: false, anticoagulants: true, pregnant: false }), true);
    expect(chips.map((c) => [c.label, c.tone])).toEqual([
      ['Sem alergias', 'ok'],
      ['Usa anticoagulante', 'warn'],
      ['Não gestante', 'ok'],
      ['Sem consentimento LGPD', 'warn'],
    ]);
  });

  it('says the anamnesis is pending, never "no allergies", before one is completed', () => {
    const labels = headerChips(t, patient(), overview(null), false).map((c) => c.label);
    expect(labels).toEqual(['Anamnese pendente']);
  });

  it('adds manual critical alerts and the LGPD consent only when the viewer may see consents', () => {
    const p = patient({
      alerts: [
        { id: 'a', kind: 'allergy', severity: 'critical', description: 'Látex', blocks: [], source: 'manual', active: true, createdAt: '' },
        { id: 'b', kind: 'allergy', severity: 'high', description: 'Dipirona', blocks: [], source: 'anamnesis', active: true, createdAt: '' },
      ],
      consents: [{ id: 'c', purpose: 'data_processing', grantedAt: '', revokedAt: null, recordedBy: null, textVersion: '1', method: 'attested', sessionId: null, documentId: null }],
    });
    expect(headerChips(t, p, null, true).map((c) => c.label)).toEqual(['Látex', 'Consentimento LGPD']);
    expect(headerChips(t, p, null, false).map((c) => c.label)).toEqual(['Látex']);
  });
});

describe('anamnesis answers as text', () => {
  const q = (over: Partial<AnamnesisQuestion>): AnamnesisQuestion => ({ id: 'x', label: 'X', required: false, kind: 'text', ...over });
  const date = (iso: string) => iso.slice(0, 10);
  it('uses the form’s own words', () => {
    expect(answerText(t, q({ kind: 'yes_no' }), { value: true, details: 'Dipirona' }, date)).toBe('Sim — Dipirona');
    expect(answerText(t, q({ kind: 'yes_no' }), { value: false }, date)).toBe('Não');
    const options = [{ id: 'toxin', label: 'Toxina' }, { id: 'ha', label: 'Ácido hialurônico' }];
    expect(answerText(t, q({ kind: 'multi', options }), { value: ['toxin', 'ha'] }, date)).toBe('Toxina, Ácido hialurônico');
    expect(answerText(t, q({ kind: 'single', options }), { value: 'ha' }, date)).toBe('Ácido hialurônico');
    expect(answerText(t, q({ kind: 'date' }), { value: '2024-01-10' }, date)).toBe('2024-01-10');
  });
  it('treats empty answers as unanswered', () => {
    expect(answerText(t, q({}), undefined, date)).toBeNull();
    expect(answerText(t, q({ kind: 'multi' }), { value: [] }, date)).toBeNull();
    expect(answerText(t, q({}), { value: '' }, date)).toBeNull();
  });
});
