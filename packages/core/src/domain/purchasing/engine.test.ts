import { describe, expect, it } from 'vitest';
import {
  addDays,
  costPerStockUnit,
  dailyUse,
  daysBetween,
  expiryBucket,
  fefoOrder,
  HORIZON_DAYS,
  hyaluronidaseStatus,
  pickFefo,
  projectFefo,
  r3,
  suggest,
  totalsByCurrency,
  type SuggestionInput,
} from './engine';

const today = '2026-01-01';
const lot = (id: string, expiresOn: string, quantity: number) => ({
  id,
  code: id.toUpperCase(),
  expiresOn,
  quantity,
});

describe('calendar helpers', () => {
  it('counts whole calendar days, across months and backwards', () => {
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0);
    expect(daysBetween('2026-01-31', '2026-03-01')).toBe(29);
    expect(daysBetween('2026-03-01', '2026-01-31')).toBe(-29);
    expect(daysBetween('2027-12-31', '2028-03-01')).toBe(61);
  });
  it('adds days to a date', () => {
    expect(addDays('2026-01-30', 3)).toBe('2026-02-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('rounds to three decimals', () => {
    expect(r3(1.23456)).toBe(1.235);
    expect(r3(0.1 + 0.2)).toBe(0.3);
  });
});

describe('dailyUse', () => {
  it('is zero without consumption, history or window', () => {
    expect(dailyUse(0, 90, 30)).toBe(0);
    expect(dailyUse(-5, 90, 30)).toBe(0);
    expect(dailyUse(10, 90, 0)).toBe(0);
    expect(dailyUse(10, 0, 30)).toBe(0);
    expect(dailyUse(Number.NaN, 90, 30)).toBe(0);
  });
  it('divides by the days of history, at least 7 and at most the window', () => {
    expect(dailyUse(30, 90, 30)).toBe(1);
    expect(dailyUse(14, 90, 1)).toBe(2);
    expect(dailyUse(180, 90, 400)).toBe(2);
  });
});

describe('fefoOrder', () => {
  it('sorts by expiry, then id (stable)', () => {
    const sorted = fefoOrder([
      lot('c', '2026-03-01', 1),
      lot('b', '2026-02-01', 1),
      lot('a', '2026-03-01', 1),
      lot('a', '2026-03-01', 2),
    ]);
    expect(sorted.map((l) => `${l.id}${l.quantity}`)).toEqual(['b1', 'a1', 'a2', 'c1']);
    expect(fefoOrder([lot('z', '2026-01-01', 1), lot('y', '2026-01-01', 1)]).map((l) => l.id)).toEqual([
      'y',
      'z',
    ]);
  });
});

describe('projectFefo', () => {
  const a = [lot('l2', '2026-03-01', 100), lot('l1', '2026-01-10', 10)];

  it('uses lots first-expiry-first-out and counts the days they cover', () => {
    const p = projectFefo(a, 2, today);
    expect(p.daysLeft).toBe(55);
    expect(p.waste).toBe(0);
    expect(p.lots).toEqual([
      { id: 'l1', code: 'L1', expiresOn: '2026-01-10', used: 10, wasted: 0 },
      { id: 'l2', code: 'L2', expiresOn: '2026-03-01', used: 100, wasted: 0 },
    ]);
    expect(p.useFirst?.id).toBe('l1');
    expect(p.remainingAt).toBe(0);
  });

  it('projects what expires before it is used as waste (never counted as days left)', () => {
    const p = projectFefo([lot('l1', '2026-01-05', 20), lot('l2', '2026-03-01', 100)], 2, today);
    expect(p.lots[0]).toMatchObject({ used: 10, wasted: 10 });
    expect(p.daysLeft).toBe(55);
    expect(p.waste).toBe(10);
  });

  it('wastes a whole lot that the rate never reaches before it expires', () => {
    const p = projectFefo([lot('a', '2026-01-10', 100), lot('b', '2026-01-10', 5)], 2, today);
    expect(p.lots).toEqual([
      { id: 'a', code: 'A', expiresOn: '2026-01-10', used: 20, wasted: 80 },
      { id: 'b', code: 'B', expiresOn: '2026-01-10', used: 0, wasted: 5 },
    ]);
    expect(p.daysLeft).toBe(10);
    expect(p.waste).toBe(85);
  });

  it('stops at a horizon and returns what is still usable then', () => {
    const p = projectFefo(a, 2, today, 7);
    expect(p.daysLeft).toBe(7);
    expect(p.remainingAt).toBe(96);
    expect(p.lots[1]).toMatchObject({ used: 4, wasted: 0 });
    const w = projectFefo([lot('l1', '2026-01-05', 20)], 2, today, 7);
    expect(w).toMatchObject({ daysLeft: 5, waste: 10, remainingAt: 0 });
  });

  it('with no consumption, nothing runs out and only lots expiring within the horizon are waste', () => {
    const p = projectFefo(a, 0, today, 30);
    expect(p.daysLeft).toBeNull();
    expect(p.waste).toBe(10);
    expect(p.remainingAt).toBe(100);
    expect(p.lots.map((l) => l.wasted)).toEqual([10, 0]);
    expect(projectFefo(a, 0, today).waste).toBe(110);
  });

  it('ignores expired and empty lots', () => {
    const p = projectFefo(
      [lot('old', '2025-12-31', 50), lot('empty', '2026-02-01', 0), lot('ok', '2026-01-02', 1)],
      1,
      today,
    );
    expect(p.lots.map((l) => l.id)).toEqual(['ok']);
    expect(p.useFirst?.id).toBe('ok');
    // The expiry day itself is usable: one unit at one per day lasts the day.
    expect(p.daysLeft).toBe(1);
    expect(projectFefo([], 1, today)).toMatchObject({ daysLeft: 0, waste: 0, useFirst: null, lots: [] });
  });
});

describe('pickFefo', () => {
  const lots = [
    lot('later', '2026-06-01', 5),
    lot('gone', '2025-12-01', 10),
    lot('near', '2026-02-01', 1),
    lot('empty', '2026-01-15', 0),
  ];
  it('picks the earliest-expiring usable lot that holds the quantity', () => {
    expect(pickFefo(lots, today)?.id).toBe('near');
    expect(pickFefo(lots, today, 1)?.id).toBe('near');
    expect(pickFefo(lots, today, 3)?.id).toBe('later');
    expect(pickFefo(lots, today, 6)).toBeNull();
    expect(pickFefo([], today)).toBeNull();
  });
});

describe('hyaluronidaseStatus', () => {
  const p = (productId: string, usable: number, minPackages: number, perPackage = 1) => ({
    productId,
    name: productId,
    perPackage,
    usable,
    minPackages,
  });
  it('is not required where no hyaluronic-acid product is stocked', () => {
    expect(hyaluronidaseStatus([p('a', 0, 1)], false)).toMatchObject({
      state: 'not_required',
      required: false,
    });
  });
  it('is ok when one product holds its minimum', () => {
    const s = hyaluronidaseStatus([p('a', 0, 2), p('b', 3000, 2, 1500)], true);
    expect(s.state).toBe('ok');
    expect(s.best).toEqual({ productId: 'b', name: 'b', usablePackages: 2, minPackages: 2 });
    expect(s.products.map((x) => x.ok)).toEqual([false, true]);
  });
  it('is low with some stock below the minimum, missing with none', () => {
    expect(hyaluronidaseStatus([p('a', 750, 1, 1500)], true).state).toBe('low');
    expect(hyaluronidaseStatus([p('a', 0, 0)], true)).toMatchObject({
      state: 'missing',
      products: [{ minPackages: 1, ok: false }],
    });
    expect(hyaluronidaseStatus([], true)).toMatchObject({ state: 'missing', best: null, products: [] });
  });
  it('never accepts a minimum below one package and ranks ties by name', () => {
    const s = hyaluronidaseStatus([p('z', 1, 0), p('y', 1, 0)], true);
    expect(s.state).toBe('ok');
    expect(s.best?.productId).toBe('y');
    expect(s.products.every((x) => x.minPackages === 1)).toBe(true);
  });
});

describe('suggest', () => {
  const base: SuggestionInput = {
    perPackage: 10,
    lots: [],
    incomingPackages: 0,
    dailyUse: 0,
    leadTimeDays: 7,
    safetyDays: 7,
    reviewDays: 30,
    minPackages: 0,
    reorderPointPackages: 0,
    targetPackages: null,
    hyaluronidaseGuard: false,
    today,
  };
  const far = addDays(today, 500);

  it('refuses a package without content', () => {
    expect(() => suggest({ ...base, perPackage: 0 })).toThrow(RangeError);
    expect(() => suggest({ ...base, perPackage: Number.NaN })).toThrow(RangeError);
  });

  it('suggests nothing for a product nobody uses and without a minimum', () => {
    const s = suggest(base);
    expect(s).toMatchObject({
      packages: 0,
      reasons: [],
      reorderLevel: 0,
      orderUpTo: 10,
      daysLeft: null,
      usableQuantity: 0,
      useFirst: null,
    });
  });

  it('refills a product below its minimum, out of stock', () => {
    const s = suggest({ ...base, minPackages: 2 });
    expect(s.reasons).toEqual(['out_of_stock', 'below_minimum']);
    expect(s).toMatchObject({ reorderLevel: 20, orderUpTo: 30, packages: 3 });
  });

  it('does not reorder while the position at arrival is above the reorder level', () => {
    const s = suggest({ ...base, dailyUse: 1, lots: [lot('a', far, 25)] });
    expect(s).toMatchObject({
      packages: 0,
      positionAtArrival: 18,
      reorderLevel: 7,
      daysLeft: 25,
      reasons: [],
    });
  });

  it('reorders from the consumption forecast up to the review period', () => {
    const s = suggest({ ...base, dailyUse: 2, lots: [lot('a', far, 25)] });
    expect(s).toMatchObject({
      positionAtArrival: 11,
      reorderLevel: 14,
      orderUpTo: 74,
      packages: 7,
      daysLeft: 12.5,
      reasons: ['forecast'],
    });
    // What is on order counts: nothing more to buy, and the forecast reason is not shown alone.
    expect(suggest({ ...base, dailyUse: 2, lots: [lot('a', far, 25)], incomingPackages: 1 })).toMatchObject({
      packages: 0,
      reasons: [],
    });
  });

  it('says when an order is already on its way', () => {
    const s = suggest({ ...base, dailyUse: 2, lots: [lot('a', far, 5)], incomingPackages: 1 });
    expect(s).toMatchObject({ positionAtArrival: 10, packages: 7 });
    expect(s.reasons).toEqual(['forecast', 'on_order']);
  });

  it('reorders at the reorder point, up to the target when set', () => {
    const s = suggest({ ...base, reorderPointPackages: 3, lots: [lot('a', far, 25)] });
    expect(s).toMatchObject({ reorderLevel: 30, orderUpTo: 40, packages: 2, reasons: ['reorder_point'] });
    expect(
      suggest({ ...base, reorderPointPackages: 3, targetPackages: 5, lots: [lot('a', far, 25)] }),
    ).toMatchObject({ orderUpTo: 50, packages: 3 });
    // A target below the reorder level never lowers it.
    expect(
      suggest({ ...base, reorderPointPackages: 3, targetPackages: 1, lots: [lot('a', far, 25)] }),
    ).toMatchObject({ orderUpTo: 30, packages: 1 });
  });

  it('keeps at least one package of hyaluronidase where hyaluronic acid is stocked', () => {
    const s = suggest({ ...base, hyaluronidaseGuard: true });
    expect(s.reasons).toEqual(['out_of_stock', 'hyaluronidase_safety']);
    expect(s).toMatchObject({ reorderLevel: 10, orderUpTo: 20, packages: 2 });
    expect(
      suggest({ ...base, hyaluronidaseGuard: true, minPackages: 2, lots: [lot('h', far, 15)] }),
    ).toMatchObject({ reasons: ['below_minimum', 'hyaluronidase_safety'], packages: 2 });
    expect(suggest({ ...base, hyaluronidaseGuard: true, lots: [lot('h', far, 10)] })).toMatchObject({
      reasons: [],
      packages: 1,
    });
  });

  it('flags stock projected to expire unused, even with nothing to buy', () => {
    const s = suggest({ ...base, lots: [lot('a', addDays(today, 10), 25)] });
    expect(s).toMatchObject({ packages: 0, waste: 25, reasons: ['expiring_stock'] });
    // The expiring lot does not count at arrival when it expires during the lead time.
    const t = suggest({
      ...base,
      minPackages: 1,
      leadTimeDays: 30,
      lots: [lot('a', addDays(today, 10), 25)],
    });
    expect(t).toMatchObject({ positionAtArrival: 0, packages: 2, reasons: ['expiring_stock'] });
  });

  it('ignores expired lots, negative rates and negative on-order figures', () => {
    const s = suggest({
      ...base,
      dailyUse: -3,
      incomingPackages: -2,
      minPackages: 1,
      lots: [lot('x', '2025-12-31', 50)],
    });
    expect(s).toMatchObject({
      usableQuantity: 0,
      positionAtArrival: 0,
      packages: 2,
      reasons: ['out_of_stock', 'below_minimum'],
    });
  });

  it('buys whole packages without floating-point surprises', () => {
    // 0.1-unit packages: (orderUpTo - position) / perPackage is exactly 3 packages.
    const s = suggest({ ...base, perPackage: 0.1, minPackages: 2, lots: [lot('a', far, 0.1)] });
    expect(s).toMatchObject({ reorderLevel: 0.2, orderUpTo: 0.3, positionAtArrival: 0.1, packages: 2 });
  });

  it('caps days left at the horizon', () => {
    expect(suggest({ ...base, dailyUse: 0.001, lots: [lot('a', addDays(today, 2000), 100)] }).daysLeft).toBe(
      HORIZON_DAYS,
    );
  });
});

describe('totalsByCurrency', () => {
  it('sums priced lines per currency in minor units', () => {
    expect(
      totalsByCurrency([
        { packages: 2, unitPriceCents: 1500, currency: 'BRL' },
        { packages: 1, unitPriceCents: 999, currency: 'USD' },
        { packages: 3, unitPriceCents: 100, currency: 'BRL' },
        { packages: 1, unitPriceCents: null, currency: 'BRL' },
        { packages: 0, unitPriceCents: 100, currency: 'BRL' },
        { packages: 1, unitPriceCents: 100, currency: null },
      ]),
    ).toEqual([
      { amountCents: 3300, currency: 'BRL' },
      { amountCents: 999, currency: 'USD' },
    ]);
    expect(
      totalsByCurrency([
        { packages: 1, unitPriceCents: 5, currency: 'USD' },
        { packages: 1, unitPriceCents: 7, currency: 'EUR' },
      ]).map((t) => t.currency),
    ).toEqual(['EUR', 'USD']);
    expect(totalsByCurrency([])).toEqual([]);
  });
  it('refuses amounts beyond safe integers', () => {
    expect(() =>
      totalsByCurrency([{ packages: 2, unitPriceCents: Number.MAX_SAFE_INTEGER, currency: 'BRL' }]),
    ).toThrow(RangeError);
  });
});

describe('costPerStockUnit', () => {
  it('divides the package price by its content, in whole minor units', () => {
    // A 100 U toxin vial at R$ 1.200,00 costs R$ 12,00 per U.
    expect(costPerStockUnit(120_000, 100)).toBe(1200);
    // A 1 ml syringe: the package price is the price per ml.
    expect(costPerStockUnit(65_000, 1)).toBe(65_000);
    // Fractional content: 1.5 ml at R$ 900,00 is R$ 600,00 per ml.
    expect(costPerStockUnit(90_000, 1.5)).toBe(60_000);
    expect(costPerStockUnit(0, 50)).toBe(0);
  });
  it('rounds half up to the minor unit', () => {
    expect(costPerStockUnit(1000, 3)).toBe(333); // 333.33…
    expect(costPerStockUnit(2000, 3)).toBe(667); // 666.66…
    expect(costPerStockUnit(5, 2)).toBe(3); // 2.5
    expect(costPerStockUnit(1, 3)).toBe(0); // 0.33…
  });
  it('refuses invalid prices and contents', () => {
    expect(() => costPerStockUnit(-1, 1)).toThrow(RangeError);
    expect(() => costPerStockUnit(10.5, 1)).toThrow(RangeError);
    expect(() => costPerStockUnit(100, 0)).toThrow(RangeError);
    expect(() => costPerStockUnit(100, -2)).toThrow(RangeError);
    expect(() => costPerStockUnit(100, Number.NaN)).toThrow(RangeError);
    expect(() => costPerStockUnit(100, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('expiryBucket', () => {
  it('puts a lot in the tightest threshold it is within; 0 when expired', () => {
    const t = [90, 60, 30];
    expect(expiryBucket(-1, t)).toBe(0);
    expect(expiryBucket(0, t)).toBe(30);
    expect(expiryBucket(30, t)).toBe(30);
    expect(expiryBucket(31, t)).toBe(60);
    expect(expiryBucket(90, t)).toBe(90);
    expect(expiryBucket(91, t)).toBeNull();
    expect(expiryBucket(10, [])).toBeNull();
  });
});
