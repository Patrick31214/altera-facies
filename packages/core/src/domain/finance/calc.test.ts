import { describe, expect, it } from 'vitest';
import {
  acceptRefinement,
  addDays,
  ageing,
  ageingRange,
  AGEING_BUCKETS,
  bucketOf,
  bucketsBetween,
  ceilDiv,
  changeBp,
  costPlusPrice,
  CurrencyTotals,
  dateOfDay,
  dayNumber,
  daysBetween,
  defaultRoundingMinor,
  demandAdjustmentBp,
  granularityFor,
  lineCostCents,
  marginBp,
  MAX_DEMAND_ADJUST_BP,
  perSession,
  period,
  previousPeriod,
  prorate,
  quantityMilli,
  roundToStep,
  settlementSchedule,
  suggestPrice,
  timeCostCents,
  type PriceInput,
} from './calc';

describe('quantities and line costs', () => {
  it('parses numerics as integer thousandths', () => {
    expect(quantityMilli('12.345')).toBe(12345);
    expect(quantityMilli('-8')).toBe(-8000);
    expect(quantityMilli('0.5')).toBe(500);
    expect(quantityMilli('1.23456')).toBe(1234);
    expect(quantityMilli(2.5)).toBe(2500);
    expect(quantityMilli(' 3 ')).toBe(3000);
    expect(() => quantityMilli('abc')).toThrow(RangeError);
    expect(() => quantityMilli('1e3')).toThrow(RangeError);
    expect(() => quantityMilli('99999999999999999')).toThrow(/out of range/);
  });

  it('costs a consumed quantity at the lot unit cost, rounding half away from zero', () => {
    // 8 U at R$ 8,90 per U.
    expect(lineCostCents(8000, 890)).toBe(7120);
    // 0.333 U at 1 cent → 0.333 → 0; 0.5 → 1 (half away from zero).
    expect(lineCostCents(333, 1)).toBe(0);
    expect(lineCostCents(500, 1)).toBe(1);
    expect(lineCostCents(1500, 3)).toBe(5); // 4.5 → 5
    expect(() => lineCostCents(0.5, 1)).toThrow();
  });

  it('costs time at an hourly cost', () => {
    expect(timeCostCents(30, 12000)).toBe(6000);
    expect(timeCostCents(45, 10001)).toBe(7501); // 7500.75 → 7501
    expect(timeCostCents(0, 99999)).toBe(0);
  });
});

describe('margins and cost-plus', () => {
  it('margin in basis points of revenue, null without revenue', () => {
    expect(marginBp(10000, 6000)).toBe(4000);
    expect(marginBp(10000, 12000)).toBe(-2000);
    expect(marginBp(3, 1)).toBe(6667);
    expect(marginBp(0, 100)).toBeNull();
    expect(marginBp(-5, 0)).toBeNull();
  });

  it('ceilDiv rounds up and validates', () => {
    expect(ceilDiv(10, 3)).toBe(4);
    expect(ceilDiv(9, 3)).toBe(3);
    expect(ceilDiv(0, 7)).toBe(0);
    expect(() => ceilDiv(-1, 3)).toThrow(RangeError);
    expect(() => ceilDiv(1, 0)).toThrow(RangeError);
    expect(() => ceilDiv(1, 1.5)).toThrow(RangeError);
  });

  it('cost-plus price reaches at least the target margin', () => {
    expect(costPlusPrice(6000, 4000)).toBe(10000);
    expect(costPlusPrice(1000, 3333)).toBe(1500); // 1499.92… → 1500
    expect(costPlusPrice(0, 5000)).toBe(0);
    expect(costPlusPrice(1234, 0)).toBe(1234);
    expect(marginBp(costPlusPrice(777, 4100), 777)).toBeGreaterThanOrEqual(4100);
    expect(() => costPlusPrice(1, 10000)).toThrow(RangeError);
    expect(() => costPlusPrice(1, -1)).toThrow(RangeError);
    expect(() => costPlusPrice(1, 10.5)).toThrow(RangeError);
  });
});

describe('rounding per currency', () => {
  it('one whole unit of each currency', () => {
    expect(defaultRoundingMinor('BRL')).toBe(100);
    expect(defaultRoundingMinor('JPY')).toBe(1);
    expect(defaultRoundingMinor('KWD')).toBe(1000);
  });

  it('rounds to steps', () => {
    expect(roundToStep(12345, 100, 'nearest')).toBe(12300);
    expect(roundToStep(12350, 100, 'nearest')).toBe(12400);
    expect(roundToStep(12301, 100, 'up')).toBe(12400);
    expect(roundToStep(12399, 100, 'down')).toBe(12300);
    expect(roundToStep(12300, 100, 'up')).toBe(12300);
    expect(roundToStep(7, 1, 'nearest')).toBe(7);
    expect(() => roundToStep(1, 0, 'up')).toThrow(RangeError);
    expect(() => roundToStep(1, 2.5, 'up')).toThrow(RangeError);
  });
});

describe('demand', () => {
  it('a quarter of booking growth, capped at ±5%', () => {
    expect(demandAdjustmentBp(0, 0)).toBe(0);
    expect(demandAdjustmentBp(3, 0)).toBe(MAX_DEMAND_ADJUST_BP);
    expect(demandAdjustmentBp(12, 10)).toBe(500); // +20% → +5%
    expect(demandAdjustmentBp(11, 10)).toBe(250); // +10% → +2.5%
    expect(demandAdjustmentBp(10, 10)).toBe(0);
    expect(demandAdjustmentBp(9, 10)).toBe(-250);
    expect(demandAdjustmentBp(0, 10)).toBe(-500);
    expect(() => demandAdjustmentBp(-1, 0)).toThrow(RangeError);
    expect(() => demandAdjustmentBp(1, 0.5)).toThrow(RangeError);
  });
});

describe('suggestPrice', () => {
  const base: PriceInput = {
    currency: 'BRL',
    costPerSessionCents: 30000,
    targetMarginBp: 4000,
    band: null,
    demand: { recent: 0, previous: 0 },
    roundingMinor: null,
    currentPriceCents: 50000,
    estimated: false,
  };

  it('cost-plus at the target margin, rounded to whole reais', () => {
    const s = suggestPrice(base);
    expect(s).toMatchObject({
      suggestedCents: 50000,
      costPlusCents: 50000,
      demandAdjustBp: 0,
      roundingMinor: 100,
      marginBp: 4000,
    });
    expect(s.reasons).toEqual(['unchanged']);
  });

  it('moves with demand and says so', () => {
    const up = suggestPrice({ ...base, demand: { recent: 20, previous: 10 } });
    expect(up.suggestedCents).toBe(52500);
    expect(up.reasons).toEqual(['demand_up', 'increase']);
    const down = suggestPrice({ ...base, demand: { recent: 5, previous: 10 } });
    expect(down.suggestedCents).toBe(47500);
    expect(down.reasons).toEqual(['demand_down', 'margin_below_target', 'decrease']);
  });

  it('never goes below cost; flags a current price below cost', () => {
    const s = suggestPrice({
      ...base,
      costPerSessionCents: 30050,
      targetMarginBp: 0,
      demand: { recent: 0, previous: 10 },
      currentPriceCents: 20000,
    });
    // cost-plus 30050, −5% → 28548 → rounds to 28500 < cost → floor at cost rounded up to 30100.
    expect(s.suggestedCents).toBe(30100);
    expect(s.reasons).toEqual(['demand_down', 'cost_floor', 'below_cost', 'increase']);
  });

  it('stays within the market band', () => {
    const raised = suggestPrice({ ...base, band: { minCents: 60000, maxCents: 90000 } });
    expect(raised.suggestedCents).toBe(60000);
    expect(raised.reasons).toEqual(['raised_to_market', 'increase']);
    const capped = suggestPrice({ ...base, band: { minCents: 31000, maxCents: 45050 } });
    expect(capped.suggestedCents).toBe(45000);
    expect(capped.reasons).toEqual(['capped_by_market', 'margin_below_target', 'decrease']);
  });

  it('a band whose top is below cost is ignored and reported', () => {
    const s = suggestPrice({ ...base, band: { minCents: 10000, maxCents: 20000 } });
    expect(s.suggestedCents).toBe(50000);
    expect(s.reasons).toEqual(['market_below_cost', 'unchanged']);
  });

  it('keeps the price inside a band narrower than the rounding step', () => {
    const s = suggestPrice({
      ...base,
      costPerSessionCents: 30000,
      band: { minCents: 30010, maxCents: 30090 },
    });
    // Rounded up to 30100 would leave the band; rounding the cap down (30000) would fall below it: the cap itself.
    expect(s.suggestedCents).toBe(30090);
    expect(s.reasons).toContain('capped_by_market');
  });

  it('rejects an inverted band and a negative cost', () => {
    expect(() => suggestPrice({ ...base, band: { minCents: 2, maxCents: 1 } })).toThrow(/band/);
    expect(() => suggestPrice({ ...base, costPerSessionCents: -1 })).toThrow(/negative/);
  });

  it('estimated or missing costs, missing current price, custom steps and currencies', () => {
    const s = suggestPrice({ ...base, costPerSessionCents: 0, currentPriceCents: null, estimated: true });
    expect(s.suggestedCents).toBe(0);
    expect(s.marginBp).toBeNull();
    expect(s.reasons).toEqual(['cost_estimated', 'no_cost_data', 'price_missing']);
    expect(suggestPrice({ ...base, roundingMinor: 500 }).suggestedCents).toBe(50000);
    expect(suggestPrice({ ...base, costPerSessionCents: 30100, roundingMinor: 1000 }).suggestedCents).toBe(
      50000,
    );
    // JPY has no minor unit; KWD has three.
    expect(
      suggestPrice({ ...base, currency: 'JPY', costPerSessionCents: 3001, currentPriceCents: null })
        .suggestedCents,
    ).toBe(5002);
    expect(
      suggestPrice({ ...base, currency: 'KWD', costPerSessionCents: 30_001, currentPriceCents: null })
        .suggestedCents,
    ).toBe(50_000);
  });
});

describe('acceptRefinement', () => {
  const s = { suggestedCents: 50000, costCents: 30000, band: { minCents: 40000, maxCents: 60000 } };
  it('accepts moves within the band, above cost and within 15%', () => {
    expect(acceptRefinement(52000, s)).toBe(52000);
    expect(acceptRefinement(57500, s)).toBe(57500);
    expect(acceptRefinement(42500, { ...s, band: null })).toBe(42500);
  });
  it('rejects everything else', () => {
    expect(acceptRefinement(-1, s)).toBeNull();
    expect(acceptRefinement(1.5, s)).toBeNull();
    expect(acceptRefinement(29999, { ...s, band: null })).toBeNull();
    expect(acceptRefinement(39999, s)).toBeNull();
    expect(acceptRefinement(60001, s)).toBeNull();
    expect(acceptRefinement(57501, { ...s, band: null })).toBeNull();
    // A band below cost does not bind (the engine ignored it too).
    expect(acceptRefinement(52000, { ...s, band: { minCents: 1, maxCents: 2 } })).toBe(52000);
  });
});

describe('calendar', () => {
  it('converts and validates ISO dates', () => {
    expect(dateOfDay(dayNumber('2026-03-01'))).toBe('2026-03-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(daysBetween('2026-01-31', '2026-01-01')).toBe(-30);
    expect(() => dayNumber('2026-02-30')).toThrow(RangeError);
    expect(() => dayNumber('26-1-1')).toThrow(RangeError);
  });

  it('buckets by day, ISO week (Monday) and month', () => {
    expect(bucketOf('2026-12-03', 'day')).toBe('2026-12-03');
    expect(bucketOf('2026-12-03', 'week')).toBe('2026-11-30');
    expect(bucketOf('2026-11-30', 'week')).toBe('2026-11-30');
    expect(bucketOf('2026-12-06', 'week')).toBe('2026-11-30');
    expect(bucketOf('2026-12-03', 'month')).toBe('2026-12');
    expect(bucketsBetween('2026-11-29', '2026-12-08', 'week')).toEqual([
      '2026-11-23',
      '2026-11-30',
      '2026-12-07',
    ]);
    expect(bucketsBetween('2026-11-15', '2027-01-02', 'month')).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(bucketsBetween('2026-12-01', '2026-12-03', 'day')).toHaveLength(3);
  });

  it('periods are bounded per granularity', () => {
    expect(period('2026-12-01', '2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31', days: 31 });
    expect(() => period('2026-12-02', '2026-12-01')).toThrow('period_inverted');
    expect(() => period('2026-01-01', '2026-12-31', 'day')).toThrow('period_too_long');
    expect(period('2026-01-01', '2026-12-31', 'week').days).toBe(365);
    expect(previousPeriod({ from: '2026-12-01', to: '2026-12-31', days: 31 })).toEqual({
      from: '2026-10-31',
      to: '2026-11-30',
      days: 31,
    });
    expect([granularityFor(31), granularityFor(90), granularityFor(365)]).toEqual(['day', 'week', 'month']);
  });
});

describe('ageing', () => {
  const today = '2026-12-03';
  it('buckets by days past due', () => {
    expect(ageing('2026-12-10', today)).toEqual({ daysOverdue: 0, bucket: 'current' });
    expect(ageing('2026-12-03', today)).toEqual({ daysOverdue: 0, bucket: 'current' });
    expect(ageing('2026-12-02', today)).toEqual({ daysOverdue: 1, bucket: 'd1_30' });
    expect(ageing('2026-11-03', today).bucket).toBe('d1_30');
    expect(ageing('2026-11-02', today).bucket).toBe('d31_60');
    expect(ageing('2026-10-04', today).bucket).toBe('d31_60');
    expect(ageing('2026-10-03', today).bucket).toBe('d61_90');
    expect(ageing('2026-09-04', today).bucket).toBe('d61_90');
    expect(ageing('2026-09-03', today)).toEqual({ daysOverdue: 91, bucket: 'd90_plus' });
  });

  it('each bucket’s due-date range agrees with ageing()', () => {
    for (const b of AGEING_BUCKETS) {
      const r = ageingRange(b, today);
      for (const due of [r.from, r.to].filter((x): x is string => x !== null))
        expect(ageing(due, today).bucket).toBe(b);
    }
    expect(ageingRange('current', today)).toEqual({ from: today, to: null });
    expect(ageingRange('d90_plus', today)).toEqual({ from: null, to: '2026-09-03' });
  });
});

describe('settlement and totals', () => {
  it('card installments settle every 30 days and add up exactly', () => {
    expect(settlementSchedule(10000, 3, '2026-12-01', 'upfront')).toEqual([
      { date: '2026-12-01', amountCents: 10000 },
    ]);
    expect(settlementSchedule(10000, null, '2026-12-01', 'per_installment')).toEqual([
      { date: '2026-12-01', amountCents: 10000 },
    ]);
    const parts = settlementSchedule(10000, 3, '2026-12-01', 'per_installment');
    expect(parts).toEqual([
      { date: '2026-12-31', amountCents: 3334 },
      { date: '2027-01-30', amountCents: 3333 },
      { date: '2027-03-01', amountCents: 3333 },
    ]);
  });

  it('CurrencyTotals never mixes currencies', () => {
    const t = new CurrencyTotals(['a', 'b'] as const);
    t.add('USD', 'a', 5);
    t.add('BRL', 'a', 10);
    t.add('BRL', 'b', 3);
    t.add('BRL', 'a', -4);
    expect(t.currencies()).toEqual(['BRL', 'USD']);
    expect(t.rows()).toEqual([
      { currency: 'BRL', a: 6, b: 3 },
      { currency: 'USD', a: 5, b: 0 },
    ]);
    expect(t.get('EUR')).toEqual({ a: 0, b: 0 });
    expect(() => t.add('BRL', 'a', 0.5)).toThrow();
  });

  it('prorates a charge over items by price (equal parts without prices)', () => {
    expect(prorate({ gross: 1000, refunds: 100, fees: 33 }, [1, 2])).toEqual([
      { gross: 333, refunds: 33, fees: 11 },
      { gross: 667, refunds: 67, fees: 22 },
    ]);
    expect(prorate({ gross: 1001, refunds: 0, fees: 0 }, [0, 0])).toEqual([
      { gross: 501, refunds: 0, fees: 0 },
      { gross: 500, refunds: 0, fees: 0 },
    ]);
  });

  it('per session and change', () => {
    expect(perSession(1001, 2)).toBe(501);
    expect(perSession(1001, 0)).toBe(0);
    expect(changeBp(110, 100)).toBe(1000);
    expect(changeBp(-50, -100)).toBe(5000);
    expect(changeBp(5, 0)).toBeNull();
  });
});
