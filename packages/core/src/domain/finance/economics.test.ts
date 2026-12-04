import { describe, expect, it } from 'vitest';
import {
  cashFlowBuckets,
  economicsTotals,
  groupRevenue,
  procedureEconomics,
  revenueSeries,
  revenueTotals,
} from './economics';
import { csvDialect, csvField, csvLine, decimalOf, decimalUnits } from './export';
import { buildInsights, type InsightInputs } from './insights';
import type { ProcedureSessions, RevenueLine } from './ledger';

const line = (p: Partial<RevenueLine>): RevenueLine => ({
  currency: 'BRL',
  clinicId: 'u1',
  professionalId: 'pro1',
  procedureId: 'p1',
  gross: 0,
  refunds: 0,
  fees: 0,
  charges: 1,
  ...p,
});

describe('revenue aggregation', () => {
  const lines = [
    line({ gross: 10000, fees: 300 }),
    line({ gross: 5000, refunds: 1000, procedureId: 'p2' }),
    line({ gross: 7000, procedureId: null, professionalId: null }),
    line({ currency: 'USD', gross: 2000, fees: 100 }),
  ];

  it('groups by dimension and currency, largest net first', () => {
    expect(groupRevenue(lines, 'procedureId')).toEqual([
      { key: 'p1', currency: 'BRL', gross: 10000, refunds: 0, fees: 300, net: 10000, charges: 1 },
      { key: null, currency: 'BRL', gross: 7000, refunds: 0, fees: 0, net: 7000, charges: 1 },
      { key: 'p2', currency: 'BRL', gross: 5000, refunds: 1000, fees: 0, net: 4000, charges: 1 },
      { key: 'p1', currency: 'USD', gross: 2000, refunds: 0, fees: 100, net: 2000, charges: 1 },
    ]);
    expect(groupRevenue(lines, 'clinicId').map((g) => [g.key, g.currency, g.net])).toEqual([
      ['u1', 'BRL', 21000],
      ['u1', 'USD', 2000],
    ]);
    // Same net: ordered by key.
    expect(
      groupRevenue(
        [line({ gross: 1, procedureId: 'b' }), line({ gross: 1, procedureId: 'a' })],
        'procedureId',
      ).map((g) => g.key),
    ).toEqual(['a', 'b']);
  });

  it('totals per currency with net and net after fees', () => {
    expect(revenueTotals(lines)).toEqual([
      {
        currency: 'BRL',
        gross: 22000,
        refunds: 1000,
        fees: 300,
        charges: 3,
        net: 21000,
        netAfterFees: 20700,
      },
      { currency: 'USD', gross: 2000, refunds: 0, fees: 100, charges: 1, net: 2000, netAfterFees: 1900 },
    ]);
  });

  it('series fills every bucket for every currency', () => {
    const s = revenueSeries(
      [
        { day: '2026-12-01', currency: 'BRL', gross: 100, refunds: 0, fees: 1 },
        { day: '2026-12-02', currency: 'BRL', gross: 50, refunds: 10, fees: 0 },
        { day: '2026-12-08', currency: 'USD', gross: 7, refunds: 0, fees: 0 },
      ],
      '2026-12-01',
      '2026-12-08',
      'week',
    );
    expect(s).toEqual([
      { bucket: '2026-11-30', currency: 'BRL', gross: 150, refunds: 10, fees: 1, net: 140 },
      { bucket: '2026-11-30', currency: 'USD', gross: 0, refunds: 0, fees: 0, net: 0 },
      { bucket: '2026-12-07', currency: 'BRL', gross: 0, refunds: 0, fees: 0, net: 0 },
      { bucket: '2026-12-07', currency: 'USD', gross: 7, refunds: 0, fees: 0, net: 7 },
    ]);
  });
});

const sessions = (
  p: Partial<ProcedureSessions> & { amounts?: ProcedureSessions['amounts'] },
): ProcedureSessions => ({
  procedureId: 'p1',
  sessions: 0,
  minutes: 0,
  missingProfessionalRate: 0,
  missingRoomRate: 0,
  untrackedApplications: 0,
  missingCostApplications: 0,
  amounts: new Map(),
  ...p,
});

describe('procedure economics', () => {
  it('revenue net of refunds against products, time and fees; per session; per currency', () => {
    const costs = new Map<string | null, ProcedureSessions>([
      [
        'p1',
        sessions({
          sessions: 2,
          minutes: 90,
          missingRoomRate: 1,
          amounts: new Map([['BRL', { product: 14240, professionalTime: 12000, roomTime: 3000 }]]),
        }),
      ],
      [
        'p3',
        sessions({
          procedureId: 'p3',
          sessions: 1,
          minutes: 30,
          missingCostApplications: 2,
          amounts: new Map([['BRL', { product: 0, professionalTime: 5000, roomTime: 0 }]]),
        }),
      ],
    ]);
    const rows = procedureEconomics(costs, [
      line({ gross: 100000, refunds: 10000, fees: 3000 }),
      line({ procedureId: 'p2', gross: 5000 }),
      line({ procedureId: 'p1', currency: 'USD', gross: 900 }),
    ]);
    expect(rows.map((r) => r.procedureId)).toEqual(['p1', 'p3', 'p2']);
    const p1 = rows[0]!;
    expect(p1).toMatchObject({ sessions: 2, minutes: 90, missingRoomRate: 1 });
    expect(p1.amounts).toEqual([
      {
        currency: 'BRL',
        revenue: 90000,
        productCost: 14240,
        professionalTime: 12000,
        roomTime: 3000,
        fees: 3000,
        totalCost: 32240,
        margin: 57760,
        marginBp: 6418,
        costPerSession: 16120,
      },
      {
        currency: 'USD',
        revenue: 900,
        productCost: 0,
        professionalTime: 0,
        roomTime: 0,
        fees: 0,
        totalCost: 0,
        margin: 900,
        marginBp: 10000,
        costPerSession: 0,
      },
    ]);
    expect(rows[1]!.amounts[0]).toMatchObject({
      revenue: 0,
      totalCost: 5000,
      margin: -5000,
      marginBp: null,
      costPerSession: 5000,
    });
    expect(rows[2]).toMatchObject({ sessions: 0, minutes: 0, missingCostApplications: 0 });
    expect(economicsTotals(rows)).toEqual([
      {
        currency: 'BRL',
        revenue: 95000,
        productCost: 14240,
        professionalTime: 17000,
        roomTime: 3000,
        fees: 3000,
        totalCost: 37240,
        margin: 57760,
        marginBp: 6080,
      },
      {
        currency: 'USD',
        revenue: 900,
        productCost: 0,
        professionalTime: 0,
        roomTime: 0,
        fees: 0,
        totalCost: 0,
        margin: 900,
        marginBp: 10000,
      },
    ]);
  });

  it('orders equal sessions by revenue, then id', () => {
    const rows = procedureEconomics(new Map(), [
      line({ procedureId: 'b', gross: 1 }),
      line({ procedureId: 'a', gross: 1 }),
      line({ procedureId: 'c', gross: 5 }),
    ]);
    expect(rows.map((r) => r.procedureId)).toEqual(['c', 'a', 'b']);
    expect(
      procedureEconomics(
        new Map([
          ['x', sessions({ procedureId: 'x' })],
          ['y', sessions({ procedureId: 'y' })],
        ]),
        [],
      ).map((r) => r.procedureId),
    ).toEqual(['x', 'y']);
  });
});

describe('cash flow buckets', () => {
  it('received and expected in, paid and expected out, with running balance per currency', () => {
    const { rows, totals } = cashFlowBuckets(
      [
        { day: '2026-12-01', currency: 'BRL', kind: 'received', cents: 10000 },
        { day: '2026-12-01', currency: 'BRL', kind: 'paid_out', cents: 3000 },
        { day: '2026-12-02', currency: 'BRL', kind: 'expected_in', cents: 5000 },
        { day: '2026-12-02', currency: 'BRL', kind: 'expected_out', cents: 1000 },
        { day: '2026-12-02', currency: 'USD', kind: 'received', cents: 50 },
      ],
      '2026-12-01',
      '2026-12-02',
      'day',
    );
    expect(rows).toEqual([
      {
        bucket: '2026-12-01',
        currency: 'BRL',
        received: 10000,
        expectedIn: 0,
        paidOut: 3000,
        expectedOut: 0,
        net: 7000,
        balance: 7000,
      },
      {
        bucket: '2026-12-01',
        currency: 'USD',
        received: 0,
        expectedIn: 0,
        paidOut: 0,
        expectedOut: 0,
        net: 0,
        balance: 0,
      },
      {
        bucket: '2026-12-02',
        currency: 'BRL',
        received: 0,
        expectedIn: 5000,
        paidOut: 0,
        expectedOut: 1000,
        net: 4000,
        balance: 11000,
      },
      {
        bucket: '2026-12-02',
        currency: 'USD',
        received: 50,
        expectedIn: 0,
        paidOut: 0,
        expectedOut: 0,
        net: 50,
        balance: 50,
      },
    ]);
    expect(totals).toEqual([
      { currency: 'BRL', received: 10000, expectedIn: 5000, paidOut: 3000, expectedOut: 1000, net: 11000 },
      { currency: 'USD', received: 50, expectedIn: 0, paidOut: 0, expectedOut: 0, net: 50 },
    ]);
  });
});

describe('insights', () => {
  const econ = (
    id: string | null,
    a: { currency?: string; marginBp: number | null; margin?: number; costPerSession?: number },
    extra: Partial<{
      sessions: number;
      missingCostApplications: number;
      missingProfessionalRate: number;
    }> = {},
  ) => ({
    procedureId: id,
    sessions: extra.sessions ?? 1,
    minutes: 30,
    untrackedApplications: 0,
    missingCostApplications: extra.missingCostApplications ?? 0,
    missingProfessionalRate: extra.missingProfessionalRate ?? 0,
    missingRoomRate: 0,
    amounts: [
      {
        currency: a.currency ?? 'BRL',
        revenue: 1,
        productCost: 0,
        professionalTime: 0,
        roomTime: 0,
        fees: 0,
        totalCost: 0,
        margin: a.margin ?? 0,
        marginBp: a.marginBp,
        costPerSession: a.costPerSession ?? 0,
      },
    ],
  });
  const all = { costs: true, receivables: true, expenses: true, pricing: true, settings: true };
  const base: InsightInputs = {
    can: all,
    overdueDays: 7,
    marginDropAlertBp: 1000,
    overdue: [{ currency: 'BRL', count: 2, cents: 50000 }],
    overdueExpenses: [{ currency: 'BRL', count: 1, cents: 9000 }],
    economics: [
      econ('neg', { marginBp: -500, margin: -100 }),
      econ('drop', { marginBp: 2000 }),
      econ(
        'below',
        { marginBp: 3000, costPerSession: 60000 },
        { missingCostApplications: 3, missingProfessionalRate: 2 },
      ),
      econ('nosess', { marginBp: 3000, costPerSession: 60000 }, { sessions: 0 }),
      econ('norev', { marginBp: null }),
      econ(null, { marginBp: -9000 }),
    ],
    previousEconomics: [econ('drop', { marginBp: 3500 }), econ('below', { marginBp: 3000 })],
    prices: new Map([
      ['below', { name: 'Toxina', priceCents: 50000, currency: 'BRL', active: true }],
      ['nosess', { name: 'Peeling', priceCents: 50000, currency: 'BRL', active: true }],
      ['noprice', { name: 'Bioestimulador', priceCents: null, currency: null, active: true }],
      ['inactive', { name: 'Antigo', priceCents: null, currency: null, active: false }],
    ]),
    openSuggestions: 4,
  };

  it('every finding points to the exact place to act, most severe first', () => {
    const out = buildInsights(base);
    expect(out.map((i) => [i.code, i.href])).toEqual([
      ['negative_margin', '/financeiro/custos?procedimento=neg'],
      ['overdue_receivables', '/financeiro/recebiveis?atraso=7'],
      ['price_below_cost', '/financeiro/precos?procedimento=below'],
      ['margin_drop', '/financeiro/custos?procedimento=drop'],
      ['missing_rates', '/financeiro/configuracoes?secao=custos-hora'],
      ['overdue_expenses', '/financeiro/despesas?situacao=vencidas'],
      ['missing_lot_costs', '/financeiro/custos?procedimento=below'],
      ['open_suggestions', '/financeiro/precos?situacao=abertas'],
      ['procedure_without_price', '/financeiro/precos?procedimento=noprice'],
    ]);
    expect(out.find((i) => i.code === 'margin_drop')?.params).toEqual({
      procedure: '',
      fromBp: 3500,
      toBp: 2000,
    });
    expect(out.find((i) => i.code === 'price_below_cost')?.money).toEqual({
      amountCents: 60000,
      currency: 'BRL',
    });
  });

  it('shows only what the person may see', () => {
    expect(
      buildInsights({
        ...base,
        can: { costs: false, receivables: false, expenses: false, pricing: false, settings: false },
      }),
    ).toEqual([]);
    const costsOnly = buildInsights({
      ...base,
      can: { ...all, pricing: false, settings: false, receivables: false, expenses: false },
    });
    expect(costsOnly.find((i) => i.code === 'price_below_cost')?.href).toBe(
      '/financeiro/custos?procedimento=below',
    );
    expect(costsOnly.some((i) => i.code === 'missing_rates' || i.code === 'open_suggestions')).toBe(false);
    expect(buildInsights({ ...base, openSuggestions: 0 }).some((i) => i.code === 'open_suggestions')).toBe(
      false,
    );
  });
});

describe('CSV', () => {
  it('writes minor units as decimals in each currency’s precision', () => {
    expect(decimalOf(123450, 'BRL')).toBe('1234.50');
    expect(decimalOf(-5, 'BRL', ',')).toBe('-0,05');
    expect(decimalOf(1234, 'JPY')).toBe('1234');
    expect(decimalOf(-1234, 'JPY')).toBe('-1234');
    expect(decimalOf(1234, 'KWD')).toBe('1.234');
    expect(decimalUnits(4167, 2)).toBe('41.67');
  });

  it('quotes and neutralises formulas', () => {
    const { separator } = csvDialect('pt-BR');
    expect(separator).toBe(';');
    expect(csvDialect('en')).toEqual({ separator: ',', decimal: '.' });
    expect(csvField(null, ';')).toBe('');
    expect(csvField('', ';')).toBe('');
    expect(csvField('Toxina', ';')).toBe('Toxina');
    expect(csvField('a;b', ';')).toBe('"a;b"');
    expect(csvField('diz "oi"', ',')).toBe('"diz ""oi"""');
    expect(csvField('linha\nnova', ',')).toBe('"linha\nnova"');
    expect(csvField(' espaço', ',')).toBe('" espaço"');
    expect(csvField('=HYPERLINK("x")', ',')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('-12,50', ';', false)).toBe('-12,50');
    expect(csvField('+5511', ',')).toBe("'+5511");
    expect(
      csvLine(
        [
          { value: 'a', text: true },
          { value: '1,5', text: false },
        ],
        ';',
      ),
    ).toBe('a;1,5\r\n');
  });
});
