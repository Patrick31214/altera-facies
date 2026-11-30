import { describe, expect, it } from 'vitest';
import { addMoney, allocate, assertCents, currencyExponent, divRound, formatMoney, isMoney, money, parseMoney, sumMoney, usageAmount } from './index';

/** Money in every ISO 4217 exponent: 0 (JPY), 2 (BRL, EUR, USD) and 3 (KWD, BHD). */
const nbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('money in currencies with 0, 2 and 3 decimals', () => {
  it('knows the exponents and refuses unknown currencies everywhere', () => {
    expect([currencyExponent('JPY'), currencyExponent('BRL'), currencyExponent('KWD')]).toEqual([0, 2, 3]);
    expect(() => currencyExponent('XXQ')).toThrow(RangeError);
    expect(() => money(1, 'ABC' as never)).toThrow('unknown currency ABC');
    expect(() => formatMoney(1, 'ABC')).toThrow(RangeError);
    expect(() => parseMoney('1', 'ABC')).toThrow(RangeError);
    expect(() => money(1.5, 'BRL')).toThrow('not an integer number of cents');
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 2)).toThrow(RangeError);
  });

  it('formats each exponent from integers, negative amounts included', () => {
    expect(nbsp(formatMoney(123_456, 'JPY', 'ja-JP'))).toMatch(/123,456$/);
    expect(nbsp(formatMoney(-123_456, 'JPY', 'en-US'))).toBe('-¥123,456');
    expect(nbsp(formatMoney(5, 'BRL'))).toBe('R$ 0,05');
    expect(nbsp(formatMoney(-123_456, 'BRL'))).toBe('-R$ 1.234,56');
    expect(nbsp(formatMoney(1_234_567, 'EUR', 'pt-PT'))).toBe('12 345,67 €');
    expect(nbsp(formatMoney(1_234_567, 'KWD', 'en-US'))).toBe('KWD 1,234.567');
    expect(nbsp(formatMoney(-7, 'BHD', 'en-US'))).toBe('-BHD 0.007');
    // Amounts beyond float precision keep every digit.
    expect(nbsp(formatMoney(9_007_199_254_740_991, 'USD', 'en-US'))).toBe('$90,071,992,547,409.91');
    expect(() => formatMoney(0.1, 'USD', 'en-US')).toThrow(RangeError);
  });

  it('parses each exponent, padding or ignoring the fraction as the currency requires', () => {
    expect(parseMoney('¥1,234', 'JPY')).toBe(1234);
    expect(parseMoney('1.234', 'JPY')).toBe(1234);
    expect(parseMoney('-500', 'JPY')).toBe(-500);
    expect(parseMoney(',5')).toBe(50);
    expect(parseMoney('.07', 'USD')).toBe(7);
    expect(parseMoney('1.234,5', 'KWD')).toBe(1_234_500);
    expect(parseMoney('KWD 1,234.567', 'KWD')).toBe(1_234_567);
    expect(parseMoney('-0,001', 'BHD')).toBe(-1);
    // Four decimals in a two-decimal currency are not a fraction: the separators are grouping.
    expect(parseMoney('1.2345', 'BRL')).toBe(1_234_500);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
    // Beyond safe integers there is no exact amount.
    expect(parseMoney('99999999999999999', 'BRL')).toBeNull();
  });

  it('sums one currency only, an empty list being zero', () => {
    expect(sumMoney('KWD', [])).toEqual({ amountCents: 0, currency: 'KWD' });
    expect(sumMoney('JPY', [money(100, 'JPY'), money(-30, 'JPY')])).toEqual({ amountCents: 70, currency: 'JPY' });
    expect(() => sumMoney('BRL', [money(1, 'BRL'), money(1, 'USD')])).toThrow('currency mismatch: BRL vs USD');
    expect(() => addMoney(money(1, 'EUR'), money(1, 'BRL'))).toThrow('currency mismatch');
  });

  it('allocates exactly, by largest remainder, for positive and negative totals', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(allocate(10, [3, 7])).toEqual([3, 7]);
    expect(allocate(7, [1, 0, 1])).toEqual([4, 0, 3]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
    expect(allocate(1, [1, 2])).toEqual([0, 1]);
    const parts = allocate(1_000_003, [17, 29, 54]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1_000_003);
    expect(() => allocate(100, [])).toThrow('invalid weights');
    expect(() => allocate(100, [1, -1])).toThrow('invalid weights');
    expect(() => allocate(100, [1.5])).toThrow('invalid weights');
    expect(() => allocate(100, [0, 0])).toThrow('weights add up to zero');
    expect(() => allocate(1.5, [1])).toThrow(RangeError);
  });

  it('divides and prices usage with commercial rounding, refusing bad denominators', () => {
    expect(divRound(-5, 2)).toBe(-3);
    expect(divRound(5, -2)).toBe(-3);
    expect(divRound(4, 3)).toBe(1);
    expect(() => divRound(1, 0)).toThrow('invalid denominator');
    expect(() => divRound(1, 1.5)).toThrow('invalid denominator');
    expect(usageAmount(3, 333, 1000)).toBe(1);
  });

  it('recognises Money values', () => {
    expect(isMoney({ amountCents: 10, currency: 'JPY' })).toBe(true);
    expect(isMoney({ amountCents: 10, currency: 'ZZZ' })).toBe(false);
    expect(isMoney({ amountCents: 1.5, currency: 'BRL' })).toBe(false);
    expect(isMoney({ amountCents: 1, currency: 7 })).toBe(false);
    expect(isMoney(null)).toBe(false);
    expect(isMoney('BRL 1')).toBe(false);
  });
});
