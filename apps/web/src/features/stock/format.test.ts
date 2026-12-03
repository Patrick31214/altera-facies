import { describe, expect, it } from 'vitest';
import {
  addDays,
  calendarDate,
  costPerStockUnit,
  daysBetween,
  defaultLot,
  expiryTone,
  fefoOrder,
  sumMoney,
  unitLabel,
  withUnit,
  type UnitT,
} from './format';
import { parentOf, parseExpiry, parseOrderFilter, parseOverviewFilter, parseTab, withQuery } from './types';

const today = '2026-12-03';
const lot = (id: string, expiresOn: string, remaining: number, locationId: string | null = null) => ({
  id,
  expiresOn,
  remaining,
  locationId,
});

describe('FEFO lot picker default', () => {
  const lots = [
    lot('c', '2027-05-01', 100),
    lot('a', '2027-01-10', 20),
    lot('x', '2026-12-01', 50),
    lot('b', '2027-01-10', 0),
    lot('d', '2027-03-01', 80, 'fridge'),
  ];

  it('offers usable lots by expiry date, never expired or empty ones', () => {
    expect(fefoOrder(lots, today).map((l) => l.id)).toEqual(['a', 'd', 'c']);
  });

  it('selects the earliest-expiring usable lot', () => {
    expect(defaultLot(lots, today)?.id).toBe('a');
  });

  it('a lot expiring today is still usable', () => {
    expect(defaultLot([lot('t', today, 5), lot('u', '2027-01-01', 5)], today)?.id).toBe('t');
  });

  it('skips a lot that cannot cover the quantity on its own', () => {
    expect(defaultLot(lots, today, { needed: 50 })?.id).toBe('d');
    expect(defaultLot(lots, today, { needed: 500 })?.id).toBe('a');
  });

  it('prefers the chosen location when it has a usable lot', () => {
    expect(defaultLot(lots, today, { locationId: 'fridge' })?.id).toBe('d');
    expect(defaultLot(lots, today, { locationId: 'elsewhere' })?.id).toBe('a');
  });

  it('is null when nothing is usable', () => {
    expect(defaultLot([lot('x', '2026-12-02', 10)], today)).toBeNull();
    expect(defaultLot([], today)).toBeNull();
  });

  it('breaks ties on the same expiry by id (stable)', () => {
    expect(fefoOrder([lot('z', '2027-01-01', 1), lot('m', '2027-01-01', 1)], today).map((l) => l.id)).toEqual(
      ['m', 'z'],
    );
  });
});

describe('dates, quantities and badges', () => {
  it('counts calendar days and adds days across months and years', () => {
    expect(daysBetween(today, '2027-01-02')).toBe(30);
    expect(daysBetween(today, '2026-12-01')).toBe(-2);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('formats a calendar date without shifting it by the time zone', () => {
    expect(calendarDate('2027-01-01', 'pt-BR')).toBe('01 de jan de 2027');
  });

  it('expiry tones', () => {
    expect([-1, 0, 30, 31, 90, 91].map(expiryTone)).toEqual([
      'err',
      'warn',
      'warn',
      'neutral',
      'neutral',
      'ok',
    ]);
  });

  it('quantities keep up to three decimals', () => {
    const t: UnitT = (key) =>
      ({ 'stock.unitShort.U': 'U', 'stock.unitShort.ml': 'ml', 'stock.unitShort.vial': 'fr.' })[key];
    expect(withUnit(t, 1.5, 'ml', 'pt-BR')).toBe('1,5 ml');
    expect(withUnit(t, 0.1234, 'ml', 'en')).toBe('0.123 ml');
    expect(withUnit(t, 2, 'vial', 'pt-BR')).toBe('2 fr.');
    expect(unitLabel(t, 'U')).toBe('U');
    expect(unitLabel(t, 'cápsula')).toBe('cápsula');
  });

  it('sums money only within one currency', () => {
    expect(
      sumMoney([{ amountCents: 100, currency: 'BRL' }, null, { amountCents: 250, currency: 'BRL' }]),
    ).toEqual({ amountCents: 350, currency: 'BRL' });
    expect(
      sumMoney([
        { amountCents: 100, currency: 'BRL' },
        { amountCents: 1, currency: 'USD' },
      ]),
    ).toBeNull();
    expect(sumMoney([null])).toBeNull();
  });

  it('turns a package price into the cost of one stock unit, rounded to the minor unit', () => {
    expect(costPerStockUnit(120_000, 100)).toBe(1200); // 100 U vial: R$ 12,00 per U
    expect(costPerStockUnit(65_000, 1)).toBe(65_000); // 1 ml syringe
    expect(costPerStockUnit(90_000, 1.5)).toBe(60_000);
    expect(costPerStockUnit(1000, 3)).toBe(333);
    expect(costPerStockUnit(2000, 3)).toBe(667);
    expect(costPerStockUnit(5, 2)).toBe(3);
    expect(costPerStockUnit(0, 10)).toBe(0);
    expect(costPerStockUnit(null, 10)).toBeNull();
    expect(costPerStockUnit(100, null)).toBeNull();
    expect(costPerStockUnit(100, undefined)).toBeNull();
    expect(costPerStockUnit(100, 0)).toBeNull();
    expect(costPerStockUnit(-1, 1)).toBeNull();
    expect(costPerStockUnit(1.5, 1)).toBeNull();
  });
});

describe('URL state', () => {
  it('parses tabs and filters, falling back on unknown values', () => {
    expect(parseTab('lotes')).toBe('lotes');
    expect(parseTab('nope')).toBe('visao');
    expect(parseOverviewFilter('abaixo-do-minimo')).toBe('abaixo-do-minimo');
    expect(parseOverviewFilter('x')).toBeNull();
    expect(parseExpiry('vencidos')).toBe('vencidos');
    // A unit's own alert threshold (15 days) is kept; nonsense falls back to no filter.
    expect(parseExpiry('15')).toBe('15');
    expect(parseExpiry('030')).toBe('30');
    expect(parseExpiry('0')).toBeNull();
    expect(parseExpiry('366')).toBeNull();
    expect(parseExpiry('1e3')).toBeNull();
    expect(parseExpiry(null)).toBeNull();
    expect(parseOrderFilter(null)).toBe('abertos');
  });

  it('an overlay keeps the list query and closes back to it', () => {
    expect(withQuery('/estoque/lotes/1', 'aba=lotes&validade=30')).toBe(
      '/estoque/lotes/1?aba=lotes&validade=30',
    );
    expect(withQuery('/estoque/pedidos/1?acao=receber', 'aba=pedidos')).toBe(
      '/estoque/pedidos/1?acao=receber&aba=pedidos',
    );
    expect(parentOf(new URLSearchParams('aba=lotes&acao=ajustar'))).toBe('/estoque?aba=lotes');
    expect(parentOf(new URLSearchParams('acao=receber'))).toBe('/estoque');
  });
});
