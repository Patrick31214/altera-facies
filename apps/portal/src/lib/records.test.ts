import { describe, expect, it } from 'vitest';
import { catalogs } from '@/i18n';
import { calendarDay, CHARGE_TONE, formatMoney, PLAN_TONE, planOptions, signError, signStep, sortCharges, sortDocuments, sortPlans, type PortalPlan } from './records';
import { isDrawnRegion, SHAPES } from './regions';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const later = (min: number) => new Date(NOW + min * 60_000).toISOString();

describe('formatMoney and calendarDay', () => {
  it('writes money in the patient language with the clinic currency', () => {
    expect(formatMoney(485000, 'BRL', 'pt-BR').replace(/\s/g, ' ')).toBe('R$ 4.850,00');
    expect(formatMoney(485000, 'BRL', 'en')).toContain('4,850.00');
    expect(formatMoney(1999, 'USD', 'en')).toBe('$19.99');
  });

  it('writes a calendar date without shifting it to another time zone', () => {
    expect(calendarDay('2026-12-10', 'pt-BR')).toBe('10 dez');
    expect(calendarDay('2026-01-01', 'en')).toBe('Jan 1');
    expect(calendarDay('2026-12-31', 'es')).toMatch(/^31 dic/);
  });
});

describe('planOptions', () => {
  const money = { amountCents: 100, currency: 'BRL' };
  const cash = { price: money, discountBps: 500, methods: ['pix' as const] };
  const card = { maxInstallments: 3, installment: money, firstInstallment: money };
  const step = { stepId: 's1', title: 'Etapa 1', amount: money };
  const opts = (o: Partial<PortalPlan['options']>): PortalPlan['options'] => ({ methods: ['pix'], cash: null, card: null, perStep: null, ...o });
  it('lists the offered options in the order the patient sees them', () => {
    expect(planOptions(opts({}))).toEqual([]);
    expect(planOptions(opts({ perStep: [step], cash }))).toEqual(['cash', 'per_step']);
    expect(planOptions(opts({ cash, card, perStep: [] }))).toEqual(['cash', 'card', 'per_step']);
  });
});

describe('sorting', () => {
  it('puts the documents waiting for a signature first, the link expiring first on top', () => {
    const docs = [
      { id: 'old', awaitingSignature: false, issuedAt: '2026-01-01T00:00:00Z', linkExpiresAt: null },
      { id: 'new', awaitingSignature: false, issuedAt: '2026-06-01T00:00:00Z', linkExpiresAt: null },
      { id: 'late', awaitingSignature: true, issuedAt: '2026-01-01T00:00:00Z', linkExpiresAt: '2026-12-20T00:00:00Z' },
      { id: 'nolink', awaitingSignature: true, issuedAt: '2026-01-01T00:00:00Z', linkExpiresAt: null },
      { id: 'soon', awaitingSignature: true, issuedAt: '2026-01-01T00:00:00Z', linkExpiresAt: '2026-12-05T00:00:00Z' },
    ];
    expect(sortDocuments(docs).map((d) => d.id)).toEqual(['soon', 'late', 'nolink', 'new', 'old']);
    expect(docs[0]!.id).toBe('old');
  });

  it('puts the open charges first, then the others newest first', () => {
    const charges = [
      { id: 'paid-old', payUrl: null, expiresAt: '2026-01-10T00:00:00Z', paidAt: '2026-01-05T00:00:00Z' },
      { id: 'open-late', payUrl: '/pagar/b', expiresAt: '2026-12-30T00:00:00Z', paidAt: null },
      { id: 'expired', payUrl: null, expiresAt: '2026-03-01T00:00:00Z', paidAt: null, createdAt: '2026-02-20T00:00:00Z' },
      { id: 'open-soon', payUrl: '/pagar/a', expiresAt: '2026-12-06T00:00:00Z', paidAt: null },
      { id: 'paid-new', payUrl: null, expiresAt: '2026-11-10T00:00:00Z', paidAt: '2026-11-05T00:00:00Z' },
      { id: 'no-created', payUrl: null, expiresAt: '2026-02-01T00:00:00Z', paidAt: null },
    ];
    expect(sortCharges(charges).map((c) => c.id)).toEqual(['open-soon', 'open-late', 'paid-new', 'expired', 'no-created', 'paid-old']);
  });

  it('puts the plans waiting for approval first, then by when they were sent', () => {
    const plans = [
      { id: 'a', awaitingAcceptance: false, sentAt: '2026-10-01T00:00:00Z' },
      { id: 'b', awaitingAcceptance: true, sentAt: '2026-09-01T00:00:00Z' },
      { id: 'c', awaitingAcceptance: false, sentAt: null },
      { id: 'd', awaitingAcceptance: false, sentAt: '2026-11-01T00:00:00Z' },
    ];
    expect(sortPlans(plans).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('signStep', () => {
  const code = (o: { expiresIn?: number; attemptsLeft?: number } = {}) => ({ expiresAt: later(o.expiresIn ?? 10), attemptsLeft: o.attemptsLeft ?? 3, resendAt: later(1), codesLeft: 4, channel: 'email' as const, hint: 'h***@x.com' });
  const view = (o: Partial<{ status: string; sealAvailable: boolean; code: ReturnType<typeof code> | null }> = {}) => ({ status: 'pending', sealAvailable: true, code: null, ...o }) as Parameters<typeof signStep>[0];

  it('follows the link: closed, unavailable, channel, code, read', () => {
    expect(signStep(view({ status: 'signed' }), null, NOW)).toBe('closed');
    expect(signStep(view({ sealAvailable: false }), null, NOW)).toBe('unavailable');
    expect(signStep(view(), null, NOW)).toBe('channel');
    expect(signStep(view({ code: code() }), null, NOW)).toBe('code');
    expect(signStep(view({ code: code() }), { accessExpiresAt: later(5) }, NOW)).toBe('read');
  });

  it('goes back to choosing a channel when the code expired or ran out of attempts, and to the code when the reading expired', () => {
    expect(signStep(view({ code: code({ expiresIn: -1 }) }), null, NOW)).toBe('channel');
    expect(signStep(view({ code: code({ attemptsLeft: 0 }) }), null, NOW)).toBe('channel');
    expect(signStep(view({ code: code() }), { accessExpiresAt: later(-1) }, NOW)).toBe('code');
  });
});

describe('signError', () => {
  it('explains every signing and payment failure with what to do next', () => {
    expect(signError('otp_invalid', { reason: 'wrong_code', attemptsLeft: 2 })).toEqual({ key: 'sign.err.wrongCode', params: { n: 2 } });
    expect(signError('otp_invalid', { reason: 'wrong_code' })).toEqual({ key: 'sign.err.wrongCode', params: { n: 0 } });
    expect(signError('otp_invalid', { reason: 'code_expired' }).key).toBe('sign.err.codeExpired');
    expect(signError('otp_invalid', { reason: 'access_expired' }).key).toBe('sign.err.accessExpired');
    expect(signError('otp_invalid', { reason: 'access_invalid' }).key).toBe('sign.err.accessExpired');
    expect(signError('otp_invalid', {}).key).toBe('sign.err.noCode');
    expect(signError('rate_limited', { reason: 'too_many_codes' }).key).toBe('sign.err.tooManyCodes');
    expect(signError('rate_limited', {}).key).toBe('sign.err.wait');
    expect(signError('channel_not_connected', {}).key).toBe('sign.err.whatsapp');
    expect(signError('link_expired', {}).key).toBe('sign.err.expired');
    expect(signError('link_revoked', { reason: 'locked' }).key).toBe('sign.err.locked');
    expect(signError('link_revoked', { reason: 'replaced' }).key).toBe('sign.err.cancelled');
    expect(signError('signature_not_configured', {}).key).toBe('sign.err.unavailable');
    expect(signError('invalid_state', { reason: 'plan_expired' }).key).toBe('sign.err.planExpired');
    expect(signError('invalid_state', { reason: 'patient_archived' }).key).toBe('sign.err.generic');
    expect(signError('conflict', { reason: 'option_locked' }).key).toBe('sign.err.optionLocked');
    expect(signError('conflict', { reason: 7 }).key).toBe('sign.err.generic');
    expect(signError('internal_error', {}).key).toBe('sign.err.generic');
  });

  it('every message it returns exists in the catalogs', () => {
    const keys = ['otp_invalid', 'rate_limited', 'channel_not_connected', 'link_expired', 'link_revoked', 'signature_not_configured', 'invalid_state', 'conflict', 'x'].map((c) => signError(c, {}).key);
    for (const k of keys) expect(catalogs['pt-BR'][k]).toBeTruthy();
  });
});

describe('tones and catalog coverage', () => {
  it('every charge and plan status has a tone and a label in pt-BR, en and es', () => {
    for (const locale of ['pt-BR', 'en', 'es'] as const) {
      const c = catalogs[locale] as Record<string, string>;
      for (const s of Object.keys(CHARGE_TONE)) expect(c[`payments.status.${s}`], `${locale} ${s}`).toBeTruthy();
      for (const s of Object.keys(PLAN_TONE)) expect(c[`plan.status.${s}`], `${locale} ${s}`).toBeTruthy();
      for (const o of ['cash', 'card', 'per_step']) expect(c[`plan.option.${o}`]).toBeTruthy();
    }
  });
});

describe('regions', () => {
  it('draws the known clinical regions and skips unknown ids', () => {
    expect(isDrawnRegion('forehead')).toBe(true);
    expect(isDrawnRegion('not_a_region')).toBe(false);
    for (const [cx, cy, rx, ry] of Object.values(SHAPES)) {
      expect(cx - rx).toBeGreaterThanOrEqual(0);
      expect(cx + rx).toBeLessThanOrEqual(200);
      expect(cy - ry).toBeGreaterThanOrEqual(0);
      expect(cy + ry).toBeLessThanOrEqual(262);
    }
  });
});
