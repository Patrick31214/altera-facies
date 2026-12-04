import { describe, expect, it } from 'vitest';
import { catalogs } from '@/i18n';
import { cashPrice, dayLabel, draftErrors, draftInput, draftMoney, draftOf, emptyStep, eventLabel, eventState, installmentOf, move, newDraft, offeredOptions, planActions, todayIso, type Draft } from './logic';
import { TREATMENT_REGIONS } from '../face3d/pages/treatmentRegions';
import { isDrawnRegion } from './regions';
import type { Plan } from './types';

const settings = { paymentMethods: ['pix', 'boleto', 'card'] as ('pix' | 'boleto' | 'card')[], maxInstallments: 10, cashDiscountBps: 500, allowPerStep: false, defaultValidityDays: 30, closingNote: 'Até breve' };
const money = (amountCents: number) => ({ amountCents, currency: 'BRL' });

const plan = (over: Partial<Plan> = {}): Plan =>
  ({
    id: 'p1',
    patientId: 'pt',
    clinicId: 'c1',
    professionalId: 'u1',
    status: 'draft',
    title: 'Plano',
    intro: null,
    goals: [{ title: 'Testa lisa', description: null }],
    considerations: null,
    closingNote: null,
    items: [
      { id: 's1', position: 1, title: 'Toxina', description: null, procedureId: null, productKind: null, regionIds: ['forehead'], quantity: null, unit: null, plannedFor: '2026-12-10', sessions: 1, price: money(150_000) },
      { id: 's2', position: 2, title: 'Lábios', description: 'AH', procedureId: null, productKind: null, regionIds: ['lips'], quantity: null, unit: null, plannedFor: null, sessions: 2, price: money(250_000) },
    ],
    total: money(400_000),
    discount: money(10_000),
    investment: money(390_000),
    validUntil: '2026-12-31',
    version: 1,
    payment: { methods: ['pix', 'card'], maxInstallments: 6, cashDiscountBps: 300, allowPerStep: true, option: null, status: 'none', target: null, paid: money(0), refunded: money(0) },
    faceAnalysisId: null,
    sentChannel: null,
    acceptedVersion: null,
    sentAt: null,
    viewedAt: null,
    decidedAt: null,
    acceptedAt: null,
    startedAt: null,
    completedAt: null,
    archived: false,
    deletionReason: null,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...over,
  });

describe('Beauty Plan money (same rounding as the server)', () => {
  it('cash discount rounds half up in basis points; instalments put the remainder in the first', () => {
    expect(cashPrice(390_000, 500)).toBe(370_500);
    expect(cashPrice(333, 500)).toBe(316);
    expect(installmentOf(100_000, 3)).toEqual({ count: 3, firstCents: 33_334, eachCents: 33_333 });
    expect(installmentOf(100, 0)).toEqual({ count: 1, firstCents: 100, eachCents: 100 });
  });

  it('offers cash with Pix or boleto, card with card, per step only with more than one step', () => {
    expect(offeredOptions(['pix', 'card'], true, 2)).toEqual(['cash', 'card', 'per_step']);
    expect(offeredOptions(['boleto'], true, 1)).toEqual(['cash']);
    expect(offeredOptions(['card'], false, 3)).toEqual(['card']);
  });
});

describe('the editor draft', () => {
  it('starts from the clinic defaults with one empty step and the default validity', () => {
    const d = newDraft(settings, '2026-12-04');
    expect(d.validUntil).toBe('2027-01-03');
    expect(d.steps).toHaveLength(1);
    expect(d.methods).toEqual(['pix', 'boleto', 'card']);
    expect(d.cashDiscountPct).toBe(5);
    expect(d.closingNote).toBe('Até breve');
    expect(newDraft({ ...settings, closingNote: null }, '2026-12-04').closingNote).toBe('');
  });

  it('round-trips a plan into the API body, keeping step ids so links survive a revision', () => {
    const d = draftOf(plan());
    const body = draftInput(d);
    expect(body.items?.map((i) => i.id)).toEqual(['s1', 's2']);
    expect(body.items?.[1]).toMatchObject({ title: 'Lábios', description: 'AH', sessions: 2, priceCents: 250_000, plannedFor: null });
    expect(body.payment).toEqual({ methods: ['pix', 'card'], maxInstallments: 6, cashDiscountBps: 300, allowPerStep: true });
    expect(body).toMatchObject({ discountCents: 10_000, validUntil: '2026-12-31', intro: null, goals: [{ title: 'Testa lisa', description: null }] });
    const noCard = draftInput({ ...d, methods: ['pix'], maxInstallments: 12, cashDiscountPct: null, discountCents: null, steps: [{ ...emptyStep(), title: ' X ', sessions: null, priceCents: null }] });
    expect(noCard.payment).toMatchObject({ maxInstallments: 1, cashDiscountBps: 0 });
    expect(noCard.items?.[0]).toMatchObject({ title: 'X', sessions: 1, priceCents: 0 });
    expect(noCard.items?.[0]).not.toHaveProperty('id');
    expect(noCard.discountCents).toBe(0);
  });

  it('shows totals while typing and the terms the patient will see', () => {
    const m = draftMoney({ ...draftOf(plan()), cashDiscountPct: 5 });
    expect(m).toMatchObject({ total: 400_000, discount: 10_000, investment: 390_000, cash: 370_500, options: ['cash', 'card', 'per_step'] });
    expect(m.card).toEqual({ count: 6, firstCents: 65_000, eachCents: 65_000 });
    const capped = draftMoney({ ...draftOf(plan()), discountCents: 999_999, methods: ['pix'], maxInstallments: null, cashDiscountPct: null });
    expect(capped).toMatchObject({ discount: 400_000, investment: 0, card: { count: 1 } });
  });

  it('flags every field the server would refuse', () => {
    const base: Draft = { ...draftOf(plan()), title: ' ', goals: [{ key: 'g', title: '', description: '' }] };
    const step = { ...emptyStep(), key: 's', sessions: 0, priceCents: null };
    const e = draftErrors({ ...base, steps: [step], discountCents: 1, validUntil: '2026-12-01', methods: [], cashDiscountPct: 60 }, 12, '2026-12-04');
    expect(e).toEqual({
      title: 'beautyPlan.err.required',
      'goals.g.title': 'beautyPlan.err.required',
      'steps.s.title': 'beautyPlan.err.required',
      'steps.s.price': 'beautyPlan.err.required',
      'steps.s.sessions': 'beautyPlan.err.sessions',
      discount: 'beautyPlan.err.discountExceeds',
      validUntil: 'beautyPlan.err.validityPast',
      methods: 'beautyPlan.err.methods',
      cashDiscount: 'beautyPlan.err.cashDiscount',
    });
    expect(draftErrors({ ...draftOf(plan()), methods: ['card'], maxInstallments: 13 }, 12, '2026-12-04')).toEqual({ maxInstallments: 'beautyPlan.err.installmentsMax' });
    expect(draftErrors({ ...draftOf(plan()), methods: ['card'], maxInstallments: null }, 12, '2026-12-04')).toEqual({ maxInstallments: 'beautyPlan.err.required' });
    expect(draftErrors(draftOf(plan()), 12, '2026-12-04')).toEqual({});
  });

  it('moves steps and goals one place, and keeps the list at the ends', () => {
    expect(move(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(move(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(move(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(move(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});

describe('what a plan allows', () => {
  it('a draft is edited and sent; a sent plan is resent; an accepted one charged; final ones archived', () => {
    expect(planActions(plan())).toMatchObject({ edit: true, editMakesVersion: false, send: true, resend: false, charge: false, cancel: true, archive: true, restore: false });
    expect(planActions(plan({ items: [] }))).toMatchObject({ send: false });
    expect(planActions(plan({ status: 'viewed' }))).toMatchObject({ send: true, resend: true, editMakesVersion: true, archive: false });
    const accepted = plan({ status: 'accepted' });
    expect(planActions(accepted)).toMatchObject({ send: false, charge: true, link: true, cancel: true });
    expect(planActions({ ...accepted, payment: { ...accepted.payment, status: 'paid' } })).toMatchObject({ charge: false });
    expect(planActions(plan({ status: 'completed' }))).toMatchObject({ edit: false, cancel: false, archive: true, charge: true });
    expect(planActions(plan({ status: 'cancelled' }))).toMatchObject({ link: false, archive: true });
    expect(planActions(plan({ archived: true }))).toMatchObject({ edit: false, send: false, archive: false, restore: true, link: false });
  });
});

describe('timeline and dates', () => {
  it('labels known events, falls back for new ones, and marks problems', () => {
    expect(eventLabel('payment_paid')).toBe('beautyPlan.event.payment_paid');
    expect(eventLabel('something_new')).toBe('beautyPlan.event.other');
    expect(eventState('payment_failed')).toBe('alert');
    expect(eventState('accepted')).toBe('done');
  });

  it('formats calendar dates without shifting the day', () => {
    expect(dayLabel('2026-12-10', 'pt-BR')).toMatch(/^10/);
    expect(dayLabel('2026-01-01', 'en', true)).toContain('2026');
    expect(todayIso(new Date(2026, 11, 4, 23, 59))).toBe('2026-12-04');
  });

  it('draws every region of the clinical vocabulary and has every event text in the three languages', () => {
    for (const r of TREATMENT_REGIONS) expect(isDrawnRegion(r.id), r.id).toBe(true);
    expect(isDrawnRegion('unknown')).toBe(false);
    for (const locale of ['pt-BR', 'en', 'es'] as const) {
      const c = catalogs[locale] as Record<string, string>;
      for (const k of ['created', 'sent', 'accepted', 'payment_paid', 'other']) expect(c[`beautyPlan.event.${k}`]).toBeTruthy();
      expect(c['beautyPlan.view.simulation']).toBeTruthy();
    }
  });
});
