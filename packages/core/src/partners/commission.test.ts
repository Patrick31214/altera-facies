import { describe, expect, it } from 'vitest';
import { addMonths, commissionFor, deviceOf, emailDomain, reversalFor, sameCompanyDomain, tierFor, validateTiers, withinDuration, type Rule } from './commission';

const first = new Date('2026-01-15T12:00:00Z');
const inv = (amountCents: number, periodStart: Date, sequence: number, currency = 'BRL') => ({ amountCents, currency, periodStart, sequence });
const mockup: Rule = {
  kind: 'percent',
  percentBp: 2000,
  amountCents: null,
  currency: null,
  duration: 'recurring',
  recurringMonths: 12,
  tiers: [
    { minSales: 50, percentBp: 2500 },
    { minSales: 150, percentBp: 3000 },
  ],
};

describe('commission math', () => {
  it('adds calendar months without overflowing short months', () => {
    expect(addMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonths(new Date('2028-01-31T10:00:00Z'), 1).toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addMonths(first, 12).toISOString()).toBe('2027-01-15T12:00:00.000Z');
  });

  it('applies the mockup rule: 20% for 12 months, 25% after 50 sales, 30% after 150', () => {
    expect(commissionFor(mockup, inv(29_900, first, 1), { sales: 1, firstPaidAt: first })).toEqual({ amountCents: 5_980, rateBp: 2000, tierIndex: -1 });
    expect(commissionFor(mockup, inv(29_900, first, 1), { sales: 50, firstPaidAt: first })).toEqual({ amountCents: 7_475, rateBp: 2500, tierIndex: 0 });
    expect(commissionFor(mockup, inv(29_900, first, 1), { sales: 151, firstPaidAt: first })).toEqual({ amountCents: 8_970, rateBp: 3000, tierIndex: 1 });
    // Month 12 is still paid, month 13 is not.
    expect(commissionFor(mockup, inv(29_900, addMonths(first, 11), 12), { sales: 1, firstPaidAt: first })).not.toBeNull();
    expect(commissionFor(mockup, inv(29_900, addMonths(first, 12), 13), { sales: 1, firstPaidAt: first })).toBeNull();
    expect(commissionFor(mockup, inv(0, first, 1), { sales: 1, firstPaidAt: first })).toBeNull();
  });

  it('pays one-off rules on the first paid invoice only, and recurring rules without end while the clinic pays', () => {
    const once: Rule = { ...mockup, duration: 'one_off', recurringMonths: null, tiers: [] };
    expect(commissionFor(once, inv(10_000, first, 1), { sales: 0, firstPaidAt: first })?.amountCents).toBe(2_000);
    expect(commissionFor(once, inv(10_000, first, 2), { sales: 0, firstPaidAt: first })).toBeNull();
    const forever: Rule = { ...mockup, recurringMonths: null, tiers: [] };
    expect(withinDuration(forever, inv(1, addMonths(first, 60), 61), first)).toBe(true);
  });

  it('pays fixed amounts only in their currency and never more than the invoice', () => {
    const fixed: Rule = { kind: 'fixed', percentBp: null, amountCents: 5_000, currency: 'BRL', duration: 'one_off', recurringMonths: null, tiers: [{ minSales: 10, amountCents: 8_000 }] };
    expect(commissionFor(fixed, inv(29_900, first, 1), { sales: 0, firstPaidAt: first })).toEqual({ amountCents: 5_000, rateBp: null, tierIndex: -1 });
    expect(commissionFor(fixed, inv(29_900, first, 1), { sales: 10, firstPaidAt: first })).toEqual({ amountCents: 8_000, rateBp: null, tierIndex: 0 });
    expect(commissionFor(fixed, inv(3_000, first, 1), { sales: 0, firstPaidAt: first })?.amountCents).toBe(3_000);
    expect(commissionFor(fixed, inv(29_900, first, 1, 'EUR'), { sales: 0, firstPaidAt: first })).toBeNull();
    const broken: Rule = { ...fixed, amountCents: null, tiers: [] };
    expect(commissionFor(broken, inv(29_900, first, 1), { sales: 0, firstPaidAt: first })).toBeNull();
    const zeroPercent: Rule = { ...mockup, percentBp: null, tiers: [] };
    expect(commissionFor(zeroPercent, inv(29_900, first, 1), { sales: 0, firstPaidAt: first })).toBeNull();
  });

  it('validates tiers (increasing thresholds, rates of the rule’s kind)', () => {
    expect(validateTiers(mockup.tiers, 'percent')).toBeNull();
    expect(validateTiers([{ minSales: 0, percentBp: 1 }], 'percent')).toBe('tier_min_sales');
    expect(validateTiers([{ minSales: 1.5, percentBp: 1 }], 'percent')).toBe('tier_min_sales');
    expect(validateTiers([{ minSales: 5, percentBp: 1 }, { minSales: 5, percentBp: 2 }], 'percent')).toBe('tier_order');
    expect(validateTiers([{ minSales: 5, amountCents: 1 }], 'percent')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, percentBp: 20_000 }], 'percent')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, percentBp: 0 }], 'percent')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, percentBp: 100, amountCents: 1 }], 'percent')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, amountCents: 100 }], 'fixed')).toBeNull();
    expect(validateTiers([{ minSales: 5 }], 'fixed')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, amountCents: 0 }], 'fixed')).toBe('tier_rate');
    expect(validateTiers([{ minSales: 5, amountCents: 5, percentBp: 1 }], 'fixed')).toBe('tier_rate');
    expect(tierFor(mockup, 49)).toBe(-1);
    expect(tierFor(mockup, 1_000)).toBe(1);
  });

  it('reverses proportionally to the refund, never more than what remains', () => {
    expect(reversalFor(5_980, 29_900, 29_900, 0)).toBe(5_980);
    expect(reversalFor(5_980, 29_900, 50_000, 0)).toBe(5_980);
    expect(reversalFor(5_980, 29_900, 14_950, 0)).toBe(2_990);
    expect(reversalFor(5_980, 29_900, 14_950, 4_000)).toBe(1_980);
    expect(reversalFor(5_980, 29_900, 14_950, 5_980)).toBe(0);
    expect(reversalFor(0, 29_900, 100, 0)).toBe(0);
    expect(reversalFor(100, 0, 100, 0)).toBe(0);
    expect(reversalFor(100, 100, 0, 0)).toBe(0);
  });

  it('detects company e-mail domains and device classes', () => {
    expect(emailDomain('Ana@Clinica.com.br')).toBe('clinica.com.br');
    expect(emailDomain('nope')).toBeNull();
    expect(sameCompanyDomain('a@clinica.com.br', 'b@CLINICA.com.br')).toBe(true);
    expect(sameCompanyDomain('a@gmail.com', 'b@gmail.com')).toBe(false);
    expect(sameCompanyDomain('a@x.com', 'b@y.com')).toBe(false);
    expect(sameCompanyDomain('nope', 'nope')).toBe(false);
    expect(deviceOf(null)).toBe('unknown');
    expect(deviceOf('Googlebot/2.1')).toBe('bot');
    expect(deviceOf('Mozilla/5.0 (iPad; CPU OS 17)')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (iPhone) Mobile')).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (Macintosh)')).toBe('desktop');
  });
});
