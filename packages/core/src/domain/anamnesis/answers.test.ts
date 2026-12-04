import { describe, expect, it } from 'vitest';
import { ANAMNESIS_TEMPLATES, renderTemplate } from './templates';
import { answeredCount, derivedAlerts, derivedFlags, missingRequired, normalizeAnswers, shapeErrors } from './answers';

const sections = renderTemplate(ANAMNESIS_TEMPLATES[0]!, 'pt-BR');

describe('anamnesis answers', () => {
  it('renders the built-in form in every language with the same questions', () => {
    const ids = (l: 'pt-BR' | 'en' | 'es') => renderTemplate(ANAMNESIS_TEMPLATES[0]!, l).flatMap((s) => s.questions.map((q) => q.id));
    expect(ids('en')).toEqual(ids('pt-BR'));
    expect(ids('es')).toEqual(ids('pt-BR'));
    expect(renderTemplate(ANAMNESIS_TEMPLATES[0]!, 'en')[0]!.title).toBe('General health');
  });

  it('checks each value against its question kind', () => {
    expect(shapeErrors(sections, { allergies: { value: true }, smoking: { value: 'never' }, previous: { value: ['toxin', 'ha'] }, last_procedure: { value: '2026-01-31' } })).toEqual({});
    expect(shapeErrors(sections, { allergies: { value: 'yes' } })).toEqual({ allergies: 'validation.invalid' });
    expect(shapeErrors(sections, { smoking: { value: 'often' } })).toEqual({ smoking: 'validation.invalid' });
    expect(shapeErrors(sections, { previous: { value: ['toxin', 'toxin'] } })).toEqual({ previous: 'validation.invalid' });
    expect(shapeErrors(sections, { last_procedure: { value: '31/01/2026' } })).toEqual({ last_procedure: 'validation.invalid' });
    expect(shapeErrors(sections, { goals: { value: 'x'.repeat(4001) } })).toEqual({ goals: 'validation.invalid' });
    expect(shapeErrors(sections, { unknown: { value: true } })).toEqual({ unknown: 'validation.unknown_question' });
    expect(shapeErrors(sections, { allergies: { value: null } })).toEqual({});
  });

  it('lists required questions without an answer (empty text and empty choices count as missing)', () => {
    const missing = missingRequired(sections, { allergies: { value: false }, goals: { value: '  ' }, previous: { value: [] } });
    expect(missing.allergies).toBeUndefined();
    expect(missing.goals).toBe('validation.required');
    expect(missing.previous).toBe('validation.required');
    expect(missing.medications).toBeUndefined();
  });

  it('keeps details only when the main answer asks for them, and drops empty answers', () => {
    expect(normalizeAnswers(sections, { allergies: { value: false, details: 'Dipirona' }, goals: { value: '  Testa ' }, medications: { value: '' } })).toEqual({ allergies: { value: false }, goals: { value: 'Testa' } });
    expect(normalizeAnswers(sections, { allergies: { value: true, details: ' Dipirona ' } })).toEqual({ allergies: { value: true, details: 'Dipirona' } });
    expect(answeredCount(sections, { allergies: { value: false }, goals: { value: 'x' } })).toBe(2);
  });

  it('derives alerts (with the details) and the header flags', () => {
    const answers = { allergies: { value: true, details: 'Dipirona' }, pregnant: { value: false }, neuromuscular: { value: true }, previous: { value: ['toxin'] } };
    const alerts = derivedAlerts(sections, answers);
    expect(alerts.map((a) => [a.questionId, a.rule.severity])).toEqual([
      ['allergies', 'moderate'],
      ['neuromuscular', 'critical'],
    ]);
    expect(alerts[0]!.description).toContain('Dipirona');
    expect(alerts[1]!.rule.blocks).toEqual(['botulinum_toxin']);
    expect(derivedFlags(sections, answers)).toEqual({ allergies: true, pregnant: false, neuromuscular: true });
  });

  it('matches alerts on a chosen option for choice questions', () => {
    const custom = [{ id: 's', title: 'S', questions: [{ id: 'q', kind: 'multi' as const, label: 'Q', required: false, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], alert: { when: 'b', kind: 'condition' as const, severity: 'low' as const, flag: 'b_flag' } }] }];
    expect(derivedAlerts(custom, { q: { value: ['a'] } })).toEqual([]);
    expect(derivedAlerts(custom, { q: { value: ['a', 'b'] } })).toHaveLength(1);
    expect(derivedFlags(custom, { q: { value: ['a'] } })).toEqual({ b_flag: false });
  });
});
