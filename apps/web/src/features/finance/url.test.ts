import { describe, expect, it } from 'vitest';
import {
  addDays,
  bucketParam,
  carriedQuery,
  expenseStatus,
  exportHref,
  hrefWith,
  isIsoDate,
  periodQuery,
  receivableFilters,
  resolvePeriod,
  todayIn,
  withCarried,
} from './url';

const q = (s: string) => new URLSearchParams(s);
const TODAY = '2026-12-03';

describe('dates', () => {
  it('validates calendar days', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('26-01-01')).toBe(false);
    expect(isIsoDate('')).toBe(false);
    expect(isIsoDate(null)).toBe(false);
    expect(isIsoDate(undefined)).toBe(false);
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-03', -29)).toBe('2026-11-04');
  });

  it("gives today's date in the unit's time zone", () => {
    const now = new Date('2026-12-04T01:30:00Z');
    expect(todayIn('America/Sao_Paulo', now)).toBe('2026-12-03');
    expect(todayIn('Asia/Tokyo', now)).toBe('2026-12-04');
  });
});

describe('resolvePeriod', () => {
  it('defaults to this month', () => {
    expect(resolvePeriod(q(''), TODAY)).toEqual({ preset: 'mes', from: '2026-12-01', to: TODAY, granularity: null, allUnits: false });
  });

  it('resolves every preset', () => {
    expect(resolvePeriod(q('periodo=mes-anterior'), TODAY)).toMatchObject({ preset: 'mes-anterior', from: '2026-11-01', to: '2026-11-30' });
    expect(resolvePeriod(q('periodo=mes-anterior'), '2026-03-15')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(resolvePeriod(q('periodo=mes-anterior'), '2026-01-10')).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(resolvePeriod(q('periodo=30d'), TODAY)).toMatchObject({ preset: '30d', from: '2026-11-04', to: TODAY });
    expect(resolvePeriod(q('periodo=90d'), TODAY)).toMatchObject({ preset: '90d', from: '2026-09-05', to: TODAY });
    expect(resolvePeriod(q('periodo=ano'), TODAY)).toMatchObject({ preset: 'ano', from: '2026-01-01', to: TODAY });
    expect(resolvePeriod(q('periodo=qualquer'), TODAY)).toMatchObject({ preset: 'mes' });
  });

  it('accepts a valid custom period, with or without the preset', () => {
    expect(resolvePeriod(q('periodo=personalizado&de=2026-01-10&ate=2026-02-10'), TODAY)).toMatchObject({ preset: 'personalizado', from: '2026-01-10', to: '2026-02-10' });
    expect(resolvePeriod(q('de=2026-01-10&ate=2026-02-10'), TODAY)).toMatchObject({ preset: 'personalizado' });
  });

  it('falls back from an invalid or too long custom period', () => {
    expect(resolvePeriod(q('periodo=personalizado&de=2026-02-10&ate=2026-01-10'), TODAY).preset).toBe('mes');
    expect(resolvePeriod(q('periodo=personalizado&de=2026-02-30&ate=2026-03-10'), TODAY).preset).toBe('mes');
    expect(resolvePeriod(q('periodo=personalizado&de=2010-01-01&ate=2026-01-01'), TODAY).preset).toBe('mes');
    expect(resolvePeriod(q('periodo=30d&de=2026-01-10&ate=2026-02-10'), TODAY).preset).toBe('30d');
  });

  it('reads the granularity and all units', () => {
    expect(resolvePeriod(q('agrupar=semana&unidades=todas'), TODAY)).toMatchObject({ granularity: 'week', allUnits: true });
    expect(resolvePeriod(q('agrupar=dia'), TODAY).granularity).toBe('day');
    expect(resolvePeriod(q('agrupar=mes'), TODAY).granularity).toBe('month');
    expect(resolvePeriod(q('agrupar=ano&unidades=sim'), TODAY)).toMatchObject({ granularity: null, allUnits: false });
    expect(resolvePeriod(q('agrupar=toString'), TODAY).granularity).toBeNull();
  });
});

describe('query helpers', () => {
  it('builds the API query of a period', () => {
    expect(periodQuery(resolvePeriod(q(''), TODAY))).toEqual({ from: '2026-12-01', to: TODAY });
    expect(periodQuery(resolvePeriod(q('agrupar=dia&unidades=todas'), TODAY))).toEqual({ from: '2026-12-01', to: TODAY, granularity: 'day', allUnits: 'true' });
  });

  it('changes, keeps and removes parameters', () => {
    expect(hrefWith('/financeiro', q('periodo=30d&faixa=1-30'), { faixa: null, agrupar: 'dia' })).toBe('/financeiro?periodo=30d&agrupar=dia');
    expect(hrefWith('/financeiro', q('faixa=1-30'), { faixa: '' })).toBe('/financeiro');
  });

  it('carries only the period and units between pages', () => {
    expect(carriedQuery(q('periodo=30d&faixa=1-30&unidades=todas&secao=x'))).toBe('?periodo=30d&unidades=todas');
    expect(carriedQuery(q('faixa=1-30'))).toBe('');
    expect(withCarried('/financeiro/despesas', '?periodo=30d')).toBe('/financeiro/despesas?periodo=30d');
    expect(withCarried('/financeiro/despesas?situacao=vencidas', '?periodo=30d')).toBe('/financeiro/despesas?situacao=vencidas&periodo=30d');
    expect(withCarried('/financeiro/despesas', '')).toBe('/financeiro/despesas');
  });

  it('links the streamed CSV export with the tenant in the query', () => {
    const p = resolvePeriod(q('agrupar=semana&unidades=todas'), TODAY);
    expect(exportHref('revenue', p, { orgId: 'o1', clinicId: 'c1' })).toBe(`/v1/finance/export.csv?kind=revenue&from=2026-12-01&to=${TODAY}&granularity=week&allUnits=true&org=o1&clinic=c1`);
    expect(exportHref('costs', resolvePeriod(q(''), TODAY), { orgId: null, clinicId: null })).toBe(`/v1/finance/export.csv?kind=costs&from=2026-12-01&to=${TODAY}`);
  });
});

describe('page filters', () => {
  const PATIENT = '0b6f7e8a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

  it('reads the receivable filters', () => {
    expect(receivableFilters(q(''))).toEqual({ state: 'open', bucket: null, overdueDays: null, patientId: null });
    expect(receivableFilters(q(`situacao=baixados&faixa=90-mais&atraso=15&paciente=${PATIENT}`))).toEqual({ state: 'resolved', bucket: 'd90_plus', overdueDays: 15, patientId: PATIENT });
    expect(receivableFilters(q('faixa=a-vencer&atraso=0')).bucket).toBe('current');
    expect(receivableFilters(q('atraso=0')).overdueDays).toBe(0);
    expect(receivableFilters(q('faixa=toString&atraso=-1&paciente=x')).bucket).toBeNull();
    expect(receivableFilters(q('atraso=abc')).overdueDays).toBeNull();
    expect(receivableFilters(q('atraso=1.5')).overdueDays).toBeNull();
    expect(receivableFilters(q('atraso=4000')).overdueDays).toBeNull();
    expect(receivableFilters(q('paciente=x')).patientId).toBeNull();
  });

  it('maps ageing buckets back to their URL value', () => {
    expect(bucketParam('current')).toBe('a-vencer');
    expect(bucketParam('d1_30')).toBe('1-30');
    expect(bucketParam('d90_plus')).toBe('90-mais');
  });

  it('reads the expense status', () => {
    expect(expenseStatus(q('situacao=vencidas'))).toBe('overdue');
    expect(expenseStatus(q('situacao=abertas'))).toBe('open');
    expect(expenseStatus(q('situacao=pagas'))).toBe('paid');
    expect(expenseStatus(q('situacao=arquivadas'))).toBe('archived');
    expect(expenseStatus(q('situacao=constructor'))).toBeNull();
    expect(expenseStatus(q(''))).toBeNull();
  });
});
