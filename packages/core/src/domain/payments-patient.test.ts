import { describe, expect, it } from 'vitest';
import type { paymentCharges } from '@af/db';
import { methodText, patientChargeStatus, portalChargeOut } from './payments-patient';

type ChargeRow = typeof paymentCharges.$inferSelect;
const NOW = new Date('2026-12-04T12:00:00Z');
const ctx = { services: { now: () => NOW, config: { appUrl: 'https://app.test' } } } as unknown as Parameters<typeof portalChargeOut>[0];
const charge = (over: Partial<ChargeRow>): ChargeRow =>
  ({
    id: '01234567-89ab-7cde-8f01-23456789abcd',
    payerPartyId: '11111111-2222-7333-8444-555555555555',
    description: 'Consulta',
    amountCents: 10_000,
    refundedCents: 0,
    currency: 'BRL',
    status: 'pending',
    method: null,
    installments: null,
    maxInstallments: 1,
    linkToken: 'tok',
    paidAt: null,
    sourceType: null,
    sourceId: null,
    expiresAt: new Date('2026-12-10T00:00:00Z'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...over,
  }) as ChargeRow;

describe('the patient’s view of a charge', () => {
  it('maps every provider status to what it means to the patient', () => {
    const cases: [ChargeRow['status'], string][] = [
      ['pending', 'open'],
      ['requires_action', 'open'],
      ['failed', 'open'],
      ['processing', 'processing'],
      ['paid', 'paid'],
      ['partially_refunded', 'partially_refunded'],
      ['refunded', 'refunded'],
      ['expired', 'expired'],
      ['canceled', 'canceled'],
      ['disputed', 'disputed'],
    ];
    for (const [s, want] of cases) expect(patientChargeStatus(s)).toBe(want);
  });

  it('links to the payment page only while payable; past expiry reads as expired', () => {
    expect(portalChargeOut(ctx, charge({}), 'Centro')).toMatchObject({ status: 'open', payUrl: 'https://app.test/pagar/tok', lastAttemptFailed: false, receiptAvailable: false, clinicName: 'Centro' });
    expect(portalChargeOut(ctx, charge({ status: 'failed' }), 'Centro')).toMatchObject({ status: 'open', lastAttemptFailed: true });
    expect(portalChargeOut(ctx, charge({ expiresAt: new Date('2026-12-04T11:00:00Z') }), 'Centro')).toMatchObject({ status: 'expired', payUrl: null });
    expect(portalChargeOut(ctx, charge({ status: 'paid', paidAt: NOW }), 'Centro')).toMatchObject({ status: 'paid', payUrl: null, receiptAvailable: true, paidAt: NOW.toISOString() });
  });

  it('names the payment method on the receipt', () => {
    expect(methodText('card', 3, 'pt-BR')).toBe('Cartão de crédito · 3×');
    expect(methodText('pix', null, 'en')).toBe('Pix');
    expect(methodText('debit', 1, 'es')).toBe('Tarjeta de débito');
    expect(methodText('wallet', null, 'pt-BR')).toBe('wallet');
    expect(methodText(null, null, 'pt-BR')).toBe('—');
  });
});
