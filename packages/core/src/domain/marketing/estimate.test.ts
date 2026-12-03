import { describe, expect, it } from 'vitest';
import { aiMaxCost, campaignCost, priceCeil, priceFor, tokensOf, withinApproved, type UnitPrice } from './estimate';

const price = (unitPriceCents: number, unitCostCents = 0, perQuantity = 1, currency = 'BRL'): UnitPrice => ({ unitPriceCents, unitCostCents, perQuantity, currency });

describe('priceFor (what the ledger records: half up)', () => {
  it('multiplies and rounds half up per quantity block', () => {
    expect(priceFor(0, 9, 1)).toBe(0);
    expect(priceFor(3, 9, 1)).toBe(27);
    expect(priceFor(1500, 30, 1000)).toBe(45);
    expect(priceFor(1, 5, 10)).toBe(1); // 0.5 → 1
    expect(priceFor(1, 4, 10)).toBe(0); // 0.4 → 0
  });

  it('refuses negative, fractional and unsafe inputs', () => {
    expect(() => priceFor(-1, 9, 1)).toThrow(RangeError);
    expect(() => priceFor(1.5, 9, 1)).toThrow(RangeError);
    expect(() => priceFor(1, -9, 1)).toThrow(RangeError);
    expect(() => priceFor(1, 9, 0)).toThrow(RangeError);
    expect(() => priceFor(1, 9, 1.5)).toThrow(RangeError);
    expect(() => priceFor(Number.MAX_SAFE_INTEGER + 1, 1, 1)).toThrow(RangeError);
  });
});

describe('priceCeil (upper bounds shown before running)', () => {
  it('always rounds up', () => {
    expect(priceCeil(1, 4, 10)).toBe(1);
    expect(priceCeil(10, 4, 10)).toBe(4);
    expect(priceCeil(0, 4, 10)).toBe(0);
  });

  it('refuses invalid inputs', () => {
    expect(() => priceCeil(-1, 1, 1)).toThrow(RangeError);
    expect(() => priceCeil(1, -1, 1)).toThrow(RangeError);
    expect(() => priceCeil(1, 1, 0)).toThrow(RangeError);
  });
});

describe('campaignCost', () => {
  const base = { recipients: 120, meter: 'whatsapp.message.marketing', currency: 'BRL' };

  it('e-mail is free', () => {
    expect(campaignCost({ ...base, sender: 'email', price: price(9) })).toMatchObject({ payer: 'free', amountCents: 0, costCents: 0, priced: true, meter: null, recipients: 120 });
  });

  it("the clinic's own WhatsApp number is paid to Meta directly (nothing billed here)", () => {
    expect(campaignCost({ ...base, sender: 'own', price: price(9) })).toMatchObject({ payer: 'meta_direct', amountCents: 0, priced: true });
  });

  it('no channel: unavailable, never priced', () => {
    expect(campaignCost({ ...base, sender: 'none', price: null })).toMatchObject({ payer: 'unavailable', priced: false, amountCents: 0 });
  });

  it('platform number without a price: shown as not priced (never guessed)', () => {
    expect(campaignCost({ ...base, sender: 'platform', price: null })).toMatchObject({ payer: 'clinic_platform', priced: false, amountCents: 0, meter: base.meter, currency: 'BRL' });
  });

  it('platform number: per-message price and platform cost in the price currency', () => {
    expect(campaignCost({ ...base, sender: 'platform', price: price(35, 21, 1, 'USD') })).toEqual({
      recipients: 120,
      sender: 'platform',
      payer: 'clinic_platform',
      meter: base.meter,
      unitPriceCents: 35,
      perQuantity: 1,
      amountCents: 4200,
      costCents: 2520,
      currency: 'USD',
      priced: true,
    });
    expect(campaignCost({ ...base, recipients: 0, sender: 'platform', price: price(35) }).amountCents).toBe(0);
  });

  it('refuses a negative or fractional audience', () => {
    expect(() => campaignCost({ ...base, recipients: -1, sender: 'email', price: null })).toThrow(RangeError);
    expect(() => campaignCost({ ...base, recipients: 2.5, sender: 'email', price: null })).toThrow(RangeError);
  });
});

describe('withinApproved (a price raised after confirmation pauses the campaign)', () => {
  it('free channels are always within', () => {
    expect(withinApproved(0, 1000, 30, null)).toBe(true);
  });

  it('compares the running total at the current price with the approved amount', () => {
    expect(withinApproved(300, 0, 30, price(10))).toBe(true);
    expect(withinApproved(300, 20, 10, price(10))).toBe(true);
    expect(withinApproved(300, 21, 10, price(10))).toBe(false);
    expect(withinApproved(300, 0, 30, price(11))).toBe(false);
  });

  it('refuses a negative approval', () => {
    expect(() => withinApproved(-1, 0, 1, price(1))).toThrow(RangeError);
  });
});

describe('aiMaxCost (prompt plus the longest answer)', () => {
  it('adds input and output upper bounds', () => {
    expect(aiMaxCost({ inputTokens: 3000, maxOutputTokens: 1200, input: price(300, 0, 1_000_000), output: price(1500, 0, 1_000_000), currency: 'BRL' })).toEqual({ maxAmountCents: 1 + 2, currency: 'BRL', priced: true });
  });

  it('is not priced when either meter has no price; uses the price currency when there is one', () => {
    expect(aiMaxCost({ inputTokens: 10, maxOutputTokens: 10, input: null, output: null, currency: 'EUR' })).toEqual({ maxAmountCents: 0, currency: 'EUR', priced: false });
    expect(aiMaxCost({ inputTokens: 10, maxOutputTokens: 10, input: price(1, 0, 1, 'USD'), output: null, currency: 'EUR' })).toEqual({ maxAmountCents: 10, currency: 'USD', priced: false });
    expect(aiMaxCost({ inputTokens: 10, maxOutputTokens: 10, input: null, output: price(2, 0, 1, 'USD'), currency: 'EUR' })).toEqual({ maxAmountCents: 20, currency: 'USD', priced: false });
  });
});

describe('tokensOf', () => {
  it('counts conservatively (3 characters per token, rounded up)', () => {
    expect(tokensOf('')).toBe(0);
    expect(tokensOf('abcd')).toBe(2);
    expect(tokensOf('abcdef')).toBe(2);
  });
});
