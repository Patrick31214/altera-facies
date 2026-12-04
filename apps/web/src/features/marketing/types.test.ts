import { describe, expect, it } from 'vitest';
import { cleanFilters, modelFilters, previewVariables, renderTemplate } from './types';

describe('modelFilters (audience proposed by an insight)', () => {
  it('maintenance of a known category: due, of that category, nothing booked', () => {
    expect(modelFilters('manutencao', 'toxin')).toEqual({
      procedureCategories: ['toxin'],
      dueForMaintenance: true,
      noUpcomingAppointment: true,
    });
  });
  it('reactivation: churn risk', () => {
    expect(modelFilters('reativacao', null)).toEqual({ churnRisk: true });
  });
  it('unknown models and categories propose nothing', () => {
    expect(modelFilters('manutencao', 'botox')).toBeNull();
    expect(modelFilters('manutencao', null)).toBeNull();
    expect(modelFilters('outro', 'toxin')).toBeNull();
    expect(modelFilters(null, null)).toBeNull();
  });
});

describe('message preview', () => {
  it('fills the template parameters in order and keeps missing ones visible', () => {
    expect(renderTemplate('Oi {{1}}, sua {{2}} está chegando. {{3}}', ['Ana', 'manutenção'])).toBe(
      'Oi Ana, sua manutenção está chegando. {{3}}',
    );
  });
  it('fills the campaign variables with the sample values only', () => {
    expect(
      previewVariables('{primeiro_nome}, a {clinica} espera você {outro}', {
        primeiro_nome: 'Ana',
        clinica: 'Clínica X',
      }),
    ).toBe('Ana, a Clínica X espera você {outro}');
  });
});

describe('cleanFilters', () => {
  it('drops empty ranges, empty lists and false flags', () => {
    expect(
      cleanFilters({
        lastVisit: { minDaysAgo: undefined, maxDaysAgo: undefined },
        procedureCategories: [],
        procedureIds: [],
        dueForMaintenance: false,
        visits: { min: 2, max: undefined },
        age: { min: Number.NaN, max: 60 },
        newWithinDays: 0,
      }),
    ).toEqual({ visits: { min: 2 }, age: { max: 60 } });
  });
  it('keeps every set filter', () => {
    const f = {
      lastVisit: { minDaysAgo: 30, maxDaysAgo: 365 },
      procedureCategories: ['filler' as const],
      procedureIds: ['0190a000-0000-7000-8000-000000000001'],
      dueForMaintenance: true,
      churnRisk: true,
      noUpcomingAppointment: true,
      visits: { min: 1, max: 9 },
      age: { min: 25, max: 60 },
      newWithinDays: 30,
      noShowWithinDays: 60,
    };
    expect(cleanFilters(f)).toEqual(f);
  });
});
