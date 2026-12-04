import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';
import type { PayOption, Plan, PlanInput, PlanMethod, PlanPaymentStatus, PlanSettings, PlanStatus } from './types';

/**
 * Pure logic of the Beauty Plan screens (kept apart from the components so it is unit tested):
 * status tones, what the plan allows next, the editor's draft ↔ API input, and the money the
 * editor shows while typing. The amounts use the same rounding as the server
 * (packages/core/src/domain/beautyplan/money.ts); the server's numbers are always the ones saved.
 */

export const STATUS_TONE: Record<PlanStatus, PillTone> = {
  draft: 'line',
  sent: 'warn',
  viewed: 'warn',
  accepted: 'ok',
  in_progress: 'ok',
  completed: 'ok',
  declined: 'neutral',
  expired: 'neutral',
  cancelled: 'neutral',
};

export const PAYMENT_TONE: Record<PlanPaymentStatus, PillTone> = {
  none: 'line',
  pending: 'warn',
  partially_paid: 'warn',
  paid: 'ok',
  partially_refunded: 'neutral',
  refunded: 'neutral',
};

const ARCHIVABLE: readonly PlanStatus[] = ['draft', 'cancelled', 'completed', 'expired', 'declined'];
const FINAL: readonly PlanStatus[] = ['cancelled', 'completed'];

/** What the plan allows now (the server enforces each; the screen only offers what can work). */
export function planActions(p: Pick<Plan, 'status' | 'archived' | 'payment' | 'items'>) {
  const live = !p.archived;
  return {
    edit: live && !FINAL.includes(p.status),
    /** Editing a plan the patient already has makes a new version that must be sent again. */
    editMakesVersion: p.status !== 'draft',
    send: live && (p.status === 'draft' || p.status === 'sent' || p.status === 'viewed') && p.items.length > 0,
    resend: p.status === 'sent' || p.status === 'viewed',
    charge: live && (p.status === 'accepted' || p.status === 'in_progress' || p.status === 'completed') && p.payment.status !== 'paid',
    link: live && p.status !== 'cancelled',
    cancel: live && !FINAL.includes(p.status),
    archive: live && ARCHIVABLE.includes(p.status),
    restore: p.archived,
  };
}

/** The payment options a plan offers (as the server computes them: cash, card, per step). */
export function offeredOptions(methods: readonly PlanMethod[], allowPerStep: boolean, stepCount: number): PayOption[] {
  const out: PayOption[] = [];
  if (methods.includes('pix') || methods.includes('boleto')) out.push('cash');
  if (methods.includes('card')) out.push('card');
  if (allowPerStep && stepCount > 1) out.push('per_step');
  return out;
}

export const bpsOf = (amountCents: number, bps: number) => Math.floor((amountCents * bps + 5_000) / 10_000);
export const cashPrice = (investmentCents: number, bps: number) => investmentCents - bpsOf(investmentCents, bps);
export function installmentOf(totalCents: number, n: number) {
  const count = Math.max(1, Math.floor(n));
  const each = Math.floor(totalCents / count);
  return { count, firstCents: totalCents - each * (count - 1), eachCents: each };
}

// ── The editor's draft ───────────────────────────────────────────────────────────────

export interface DraftGoal {
  key: string;
  title: string;
  description: string;
}

export interface DraftStep {
  key: string;
  /** The saved step (its session links survive a revision); null for a new one. */
  id: string | null;
  title: string;
  description: string;
  procedureId: string | null;
  regionIds: string[];
  plannedFor: string | null;
  sessions: number | null;
  priceCents: number | null;
}

export interface Draft {
  title: string;
  intro: string;
  goals: DraftGoal[];
  steps: DraftStep[];
  discountCents: number | null;
  validUntil: string | null;
  considerations: string;
  closingNote: string;
  methods: PlanMethod[];
  maxInstallments: number | null;
  /** The cash discount as a percentage with up to two decimals (5.5 = 5,5%). */
  cashDiscountPct: number | null;
  allowPerStep: boolean;
}

let seq = 0;
export const newKey = () => `k${++seq}`;

export const emptyStep = (): DraftStep => ({ key: newKey(), id: null, title: '', description: '', procedureId: null, regionIds: [], plannedFor: null, sessions: 1, priceCents: null });
export const emptyGoal = (): DraftGoal => ({ key: newKey(), title: '', description: '' });

const addDays = (today: string, days: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** A new plan: the clinic's defaults (payment terms, validity, closing note) and one empty step. */
export function newDraft(s: Pick<PlanSettings, 'paymentMethods' | 'maxInstallments' | 'cashDiscountBps' | 'allowPerStep' | 'defaultValidityDays' | 'closingNote'>, today: string): Draft {
  return {
    title: '',
    intro: '',
    goals: [],
    steps: [emptyStep()],
    discountCents: 0,
    validUntil: addDays(today, s.defaultValidityDays),
    considerations: '',
    closingNote: s.closingNote ?? '',
    methods: [...s.paymentMethods],
    maxInstallments: s.maxInstallments,
    cashDiscountPct: s.cashDiscountBps / 100,
    allowPerStep: s.allowPerStep,
  };
}

export function draftOf(p: Plan): Draft {
  return {
    title: p.title,
    intro: p.intro ?? '',
    goals: p.goals.map((g) => ({ key: newKey(), title: g.title, description: g.description ?? '' })),
    steps: p.items.map((i) => ({
      key: newKey(),
      id: i.id,
      title: i.title,
      description: i.description ?? '',
      procedureId: i.procedureId,
      regionIds: [...i.regionIds],
      plannedFor: i.plannedFor,
      sessions: i.sessions,
      priceCents: i.price.amountCents,
    })),
    discountCents: p.discount.amountCents,
    validUntil: p.validUntil,
    considerations: p.considerations ?? '',
    closingNote: p.closingNote ?? '',
    methods: [...p.payment.methods],
    maxInstallments: p.payment.maxInstallments,
    cashDiscountPct: p.payment.cashDiscountBps / 100,
    allowPerStep: p.payment.allowPerStep,
  };
}

/** Total, discount, investment, the cash price and the card instalment, as the patient will see them. */
export function draftMoney(d: Draft) {
  const total = d.steps.reduce((n, s) => n + (s.priceCents ?? 0), 0);
  const discount = Math.min(d.discountCents ?? 0, total);
  const investment = total - discount;
  const bps = Math.round((d.cashDiscountPct ?? 0) * 100);
  const card = installmentOf(investment, d.methods.includes('card') ? (d.maxInstallments ?? 1) : 1);
  return { total, discount, investment, cash: cashPrice(investment, bps), card, options: offeredOptions(d.methods, d.allowPerStep, d.steps.length) };
}

export type DraftErrors = Partial<Record<string, MessageKey>>;

/** Field errors before saving (the server validates again). Keys: `title`, `steps.<key>.title`… */
export function draftErrors(d: Draft, countryMaxInstallments: number, today: string): DraftErrors {
  const e: DraftErrors = {};
  if (!d.title.trim()) e.title = 'beautyPlan.err.required';
  d.goals.forEach((g) => {
    if (!g.title.trim()) e[`goals.${g.key}.title`] = 'beautyPlan.err.required';
  });
  d.steps.forEach((s) => {
    if (!s.title.trim()) e[`steps.${s.key}.title`] = 'beautyPlan.err.required';
    if (s.priceCents === null) e[`steps.${s.key}.price`] = 'beautyPlan.err.required';
    if (!s.sessions || s.sessions < 1 || s.sessions > 50) e[`steps.${s.key}.sessions`] = 'beautyPlan.err.sessions';
  });
  const total = d.steps.reduce((n, s) => n + (s.priceCents ?? 0), 0);
  if ((d.discountCents ?? 0) > total) e.discount = 'beautyPlan.err.discountExceeds';
  if (d.validUntil && d.validUntil < today) e.validUntil = 'beautyPlan.err.validityPast';
  if (d.methods.length === 0) e.methods = 'beautyPlan.err.methods';
  if (d.methods.includes('card') && (!d.maxInstallments || d.maxInstallments < 1)) e.maxInstallments = 'beautyPlan.err.required';
  if (d.methods.includes('card') && (d.maxInstallments ?? 0) > countryMaxInstallments) e.maxInstallments = 'beautyPlan.err.installmentsMax';
  const pct = d.cashDiscountPct ?? 0;
  if (pct < 0 || pct > 50) e.cashDiscount = 'beautyPlan.err.cashDiscount';
  return e;
}

/** The API body (create and update share it; a create never carries step ids). */
export function draftInput(d: Draft): Omit<PlanInput, 'patientId'> {
  const text = (s: string) => (s.trim() ? s.trim() : null);
  return {
    title: d.title.trim(),
    intro: text(d.intro),
    goals: d.goals.map((g) => ({ title: g.title.trim(), description: text(g.description) })),
    considerations: text(d.considerations),
    closingNote: text(d.closingNote),
    items: d.steps.map((s) => ({
      ...(s.id ? { id: s.id } : {}),
      title: s.title.trim(),
      description: text(s.description),
      procedureId: s.procedureId,
      regionIds: [...s.regionIds],
      plannedFor: s.plannedFor,
      sessions: s.sessions ?? 1,
      priceCents: s.priceCents ?? 0,
    })),
    discountCents: d.discountCents ?? 0,
    validUntil: d.validUntil,
    payment: {
      methods: [...d.methods],
      maxInstallments: d.methods.includes('card') ? Math.max(1, d.maxInstallments ?? 1) : 1,
      cashDiscountBps: Math.round((d.cashDiscountPct ?? 0) * 100),
      allowPerStep: d.allowPerStep,
    },
  };
}

/** Moves an item one place up or down (steps and goals keep the order the professional chose). */
export function move<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (to < 0 || to >= list.length) return [...list];
  const out = [...list];
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}

// ── Timeline ─────────────────────────────────────────────────────────────────────────

const EVENT_KEYS = [
  'created',
  'revised',
  'sent',
  'resent',
  'viewed',
  'accepted',
  'charge_created',
  'payment_paid',
  'payment_failed',
  'payment_refunded',
  'payment_expired',
  'charge_canceled',
  'started',
  'completed',
  'step_linked',
  'step_unlinked',
  'expired',
  'cancelled',
  'archived',
  'restored',
] as const;
type EventKind = (typeof EVENT_KEYS)[number];

const isEventKind = (k: string): k is EventKind => (EVENT_KEYS as readonly string[]).includes(k);

/** The timeline label of an event (unknown kinds — a newer server — read as a generic update). */
export function eventLabel(kind: string): MessageKey {
  return isEventKind(kind) ? `beautyPlan.event.${kind}` : 'beautyPlan.event.other';
}

/** How an event reads on the timeline: problems stand out, the rest are things that happened. */
export function eventState(kind: string): 'done' | 'alert' {
  return kind === 'payment_failed' || kind === 'cancelled' || kind === 'expired' || kind === 'payment_refunded' ? 'alert' : 'done';
}

/** A calendar date ("2026-12-10") as a short day and month, without shifting it to another time zone. */
export function dayLabel(date: string, locale: string, withYear = false): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/** Today in the browser's calendar (the validity date the editor proposes). */
export function todayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
