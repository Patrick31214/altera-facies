import { describe, expect, it } from 'vitest';
import { addMoney, applyDiscount, assertCents, divRound, formatMoney, money, monthlyEquivalent, parseMoney, percentOf, usageAmount } from './index';

const nbsp = (s: string) => s.replace(/\u00a0/g, ' ');

describe('money', () => {
  it('rounds half away from zero with integers only', () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(-5, 2)).toBe(-3);
    expect(divRound(4, 3)).toBe(1);
    expect(divRound(10, -4)).toBe(-3);
    expect(() => divRound(1, 0)).toThrow();
    expect(() => assertCents(1.5)).toThrow();
  });
  it('applies percent (basis points) and fixed discounts, never below zero', () => {
    expect(percentOf(49_900, 3_000)).toBe(14_970);
    expect(applyDiscount(49_900, { kind: 'percent', percentBp: 3_000 })).toBe(34_930);
    expect(applyDiscount(5_000, { kind: 'fixed', amountOffCents: 9_000 })).toBe(0);
    expect(applyDiscount(5_000, null)).toBe(5_000);
  });
  it('computes monthly equivalents and usage amounts', () => {
    expect(monthlyEquivalent(499_000, 'annual')).toBe(41_583);
    expect(monthlyEquivalent(49_900, 'monthly')).toBe(49_900);
    expect(usageAmount(2_000, 6)).toBe(12_000);
    expect(usageAmount(15, 1, 10)).toBe(2);
  });
  it('formats BRL in pt-BR without floating point', () => {
    expect(nbsp(formatMoney(123_456))).toBe('R$ 1.234,56');
    expect(nbsp(formatMoney(5))).toBe('R$ 0,05');
    expect(nbsp(formatMoney(-29_900))).toBe('-R$ 299,00');
    expect(formatMoney(100, 'USD', 'en')).toBe('$1.00');
    expect(nbsp(formatMoney(900_719_925_474_099))).toBe('R$ 9.007.199.254.740,99');
  });
  it('parses user input into cents', () => {
    expect(parseMoney('R$ 1.234,56')).toBe(123_456);
    expect(parseMoney('1234,5')).toBe(123_450);
    expect(parseMoney('1,234.56')).toBe(123_456);
    expect(parseMoney('299')).toBe(29_900);
    expect(parseMoney('-10,00')).toBe(-1_000);
    expect(parseMoney('abc')).toBeNull();
  });
  it('adds money of the same currency only', () => {
    expect(addMoney(money(100), money(250))).toEqual({ amountCents: 350, currency: 'BRL' });
    expect(() => addMoney(money(1), money(1, 'USD'))).toThrow(/currency/);
  });
});
