import { describe, expect, it } from 'vitest';
import { applyCredit, bpsOf, cashPrice, chargeKey, installments, offeredOptions, parseChargeKey, paymentStatusOf, prorate, stepShares } from './money';

describe('Beauty Plan money (integer cents)', () => {
  it('discounts in basis points, rounded half up', () => {
    expect(bpsOf(485_000, 500)).toBe(24_250);
    expect(cashPrice(485_000, 500)).toBe(460_750);
    expect(bpsOf(1, 5_000)).toBe(1);
    expect(bpsOf(3, 1_000)).toBe(0);
    expect(cashPrice(10_000, 0)).toBe(10_000);
  });

  it('prorates exactly (largest remainder, ties to the earlier part)', () => {
    expect(prorate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(prorate(400_000, [300_000, 185_000])).toEqual([247_423, 152_577]);
    expect(prorate(10, [0, 0])).toEqual([5, 5]);
    expect(prorate(0, [5, 5])).toEqual([0, 0]);
    expect(prorate(7, [])).toEqual([]);
    for (const total of [1, 99, 12_345, 485_000]) expect(prorate(total, [3, 7, 11]).reduce((a, b) => a + b, 0)).toBe(total);
  });

  it('splits the investment over the steps', () => {
    expect(stepShares([{ id: 'a', priceCents: 300_000 }, { id: 'b', priceCents: 185_000 }], 485_000)).toEqual([
      { id: 'a', amountCents: 300_000 },
      { id: 'b', amountCents: 185_000 },
    ]);
  });

  it('takes credit off the parts in order and drops what is covered', () => {
    const parts = [{ k: 'a', amountCents: 300 }, { k: 'b', amountCents: 200 }];
    expect(applyCredit(parts, 0)).toEqual(parts);
    expect(applyCredit(parts, 350)).toEqual([{ k: 'b', amountCents: 150 }]);
    expect(applyCredit(parts, 500)).toEqual([]);
    expect(applyCredit(parts, -10)).toEqual(parts);
  });

  it('instalments carry the remainder in the first', () => {
    expect(installments(485_000, 10)).toEqual({ count: 10, firstCents: 48_500, eachCents: 48_500 });
    expect(installments(100_001, 3)).toEqual({ count: 3, firstCents: 33_335, eachCents: 33_333 });
    expect(installments(500, 0)).toEqual({ count: 1, firstCents: 500, eachCents: 500 });
  });

  it('offers what the clinic chose', () => {
    expect(offeredOptions(['pix', 'boleto', 'card'], true, 2)).toEqual(['cash', 'card', 'per_step']);
    expect(offeredOptions(['card'], true, 1)).toEqual(['card']);
    expect(offeredOptions(['boleto'], false, 3)).toEqual(['cash']);
  });

  it('derives the payment status', () => {
    expect(paymentStatusOf({ targetCents: null, paidCents: 0, refundedCents: 0 })).toBe('none');
    expect(paymentStatusOf({ targetCents: null, paidCents: 100, refundedCents: 0 })).toBe('partially_paid');
    expect(paymentStatusOf({ targetCents: 0, paidCents: 0, refundedCents: 0 })).toBe('none');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 0, refundedCents: 0 })).toBe('pending');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 200, refundedCents: 0 })).toBe('partially_paid');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 500, refundedCents: 0 })).toBe('paid');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 700, refundedCents: 200 })).toBe('paid');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 500, refundedCents: 100 })).toBe('partially_refunded');
    expect(paymentStatusOf({ targetCents: 500, paidCents: 500, refundedCents: 500 })).toBe('refunded');
  });

  it('round-trips charge keys and rejects others', () => {
    const plan = '01234567-89ab-7cde-8f01-23456789abcd';
    const step = '11111111-2222-7333-8444-555555555555';
    expect(parseChargeKey(chargeKey(plan, 3, 'cash', 0))).toEqual({ planId: plan, version: 3, part: 'cash', attempt: 0 });
    expect(parseChargeKey(chargeKey(plan, 1, `step-${step}`, 2))).toEqual({ planId: plan, version: 1, part: `step-${step}`, attempt: 2 });
    expect(parseChargeKey(null)).toBeNull();
    expect(parseChargeKey('charge:abc')).toBeNull();
    expect(parseChargeKey(`bp:${plan}:v1:wire:0`)).toBeNull();
  });
});
