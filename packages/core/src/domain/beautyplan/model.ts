import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  beautyPlanEvents,
  beautyPlanItemSessions,
  beautyPlanVersions,
  beautyPlans,
  clinics,
  newId,
  paymentCharges,
  procedures,
  storedObjects,
  treatmentSessions,
  users,
  type BeautyPlanEventKind,
  type Tx,
} from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n/index';
import { signFileUrl } from '../../platform/signed-urls';
import { openJson, sealJson, sha256Hex } from '../clinical/crypto';
import { openPlanContent, planItems, planSettings, zPlanStatus, zPlanPaymentStatus, type PlanRow } from '../clinical/plans';
import { patientChargeStatus, zPatientChargeStatus } from '../payments-patient';
import { iso, isoOrNull, zId, zIso } from '../shared';
import { REGIONS } from '../voice/regions';
import { cashPrice, installments, offeredOptions, parseChargeKey, stepShares, type PlanMethod } from './money';

/**
 * What a sent Beauty Plan is: a frozen snapshot per version (sealed; the patient reads and signs
 * exactly this), the clinic's presentation (name, logo, accent colour, else the Nacre defaults),
 * the plan's timeline, and the patient's view built from the snapshot plus the live payment and
 * progress state.
 */
export interface PlanSnapshot {
  readonly v: 1;
  readonly number: number;
  readonly title: string;
  readonly intro: string | null;
  readonly goals: { title: string; description: string | null }[];
  readonly considerations: string | null;
  readonly closingNote: string | null;
  readonly steps: {
    id: string;
    position: number;
    title: string;
    description: string | null;
    procedureName: string | null;
    regionIds: string[];
    plannedFor: string | null;
    sessions: number;
    priceCents: number;
  }[];
  readonly totalCents: number;
  readonly discountCents: number;
  readonly investmentCents: number;
  readonly currency: string;
  readonly validUntil: string | null;
  readonly payment: { methods: PlanMethod[]; maxInstallments: number; cashDiscountBps: number; allowPerStep: boolean };
  readonly professionalName: string;
}

export type VersionRow = typeof beautyPlanVersions.$inferSelect;
type ChargeRow = typeof paymentCharges.$inferSelect;

/** Builds the snapshot of the plan as it is now (to be frozen as version `plan.version`). */
export async function snapshotOf(ctx: Pick<ActionContext, 'tx' | 'services'>, p: PlanRow): Promise<PlanSnapshot> {
  const items = await planItems(ctx, p.id);
  const content = await openPlanContent(ctx, p);
  const procIds = [...new Set(items.map((i) => i.procedureId).filter((x): x is string => !!x))];
  const procs = procIds.length ? await ctx.tx.select({ id: procedures.id, name: procedures.name }).from(procedures).where(inArray(procedures.id, procIds)) : [];
  const [pro] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, p.professionalId));
  return {
    v: 1,
    number: p.version,
    title: p.title,
    intro: content.intro,
    goals: content.goals,
    considerations: content.considerations,
    closingNote: content.closingNote,
    steps: items.map((i) => ({
      id: i.id,
      position: i.position,
      title: i.title,
      description: i.description,
      procedureName: procs.find((x) => x.id === i.procedureId)?.name ?? null,
      regionIds: i.regionIds,
      plannedFor: i.plannedFor,
      sessions: i.sessions,
      priceCents: i.priceCents,
    })),
    totalCents: p.totalCents,
    discountCents: p.discountCents,
    investmentCents: p.totalCents - p.discountCents,
    currency: p.currency,
    validUntil: p.validUntil,
    payment: { methods: p.paymentMethods, maxInstallments: p.maxInstallments, cashDiscountBps: p.cashDiscountBps, allowPerStep: p.allowPerStep },
    professionalName: pro?.name ?? '',
  };
}

export function sealSnapshot(services: Pick<Services, 'crypto'>, versionId: string, s: PlanSnapshot) {
  const json = JSON.stringify(s);
  return { ciphertext: sealJson(services.crypto, 'beauty_plan_versions', 'content', versionId, s), sha256: sha256Hex(json) };
}

export async function openSnapshot(services: Pick<Services, 'crypto'>, v: VersionRow): Promise<PlanSnapshot> {
  const s = await openJson<PlanSnapshot>(services.crypto, 'beauty_plan_versions', 'content', v.id, v.contentCiphertext);
  if (!s) throw new AppError('internal_error', { details: { reason: 'plan_version_unreadable' } });
  return s;
}

/** The plan's latest sent version (superseded or not), or null when it was never sent. */
export async function latestVersion(tx: Tx, planId: string): Promise<VersionRow | null> {
  const [v] = await tx.select().from(beautyPlanVersions).where(and(eq(beautyPlanVersions.planId, planId), isNull(beautyPlanVersions.deletedAt))).orderBy(desc(beautyPlanVersions.number)).limit(1);
  return v ?? null;
}

/** The version the patient can act on: the latest one, if not superseded by a revision. */
export async function liveVersion(tx: Tx, planId: string): Promise<VersionRow | null> {
  const v = await latestVersion(tx, planId);
  return v && !v.supersededAt ? v : null;
}

// ── Timeline ───────────────────────────────────────────────────────────────────────────
export async function logEvent(
  tx: Tx,
  p: Pick<PlanRow, 'id' | 'organizationId' | 'version'>,
  kind: BeautyPlanEventKind,
  actor: { type: 'user' | 'patient' | 'system'; userId?: string | null },
  data: Record<string, unknown> = {},
  at?: Date,
): Promise<void> {
  await tx.insert(beautyPlanEvents).values({ id: newId(), organizationId: p.organizationId, planId: p.id, version: p.version, kind, actorType: actor.type, actorUserId: actor.userId ?? null, data, ...(at ? { at } : {}) });
}

export const zEvent = z.object({
  id: zId(),
  version: z.number().int(),
  kind: z.string(),
  actorType: z.enum(['user', 'patient', 'system']),
  actorName: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  at: zIso(),
});

export async function timelineOf(tx: Tx, planId: string) {
  const rows = await tx
    .select({ e: beautyPlanEvents, name: users.displayName })
    .from(beautyPlanEvents)
    .leftJoin(users, eq(users.id, beautyPlanEvents.actorUserId))
    .where(and(eq(beautyPlanEvents.planId, planId), isNull(beautyPlanEvents.deletedAt)))
    .orderBy(asc(beautyPlanEvents.at), asc(beautyPlanEvents.id));
  return rows.map((r) => ({ id: r.e.id, version: r.e.version, kind: r.e.kind, actorType: r.e.actorType, actorName: r.name ?? null, data: r.e.data, at: iso(r.e.at) }));
}

// ── Presentation ───────────────────────────────────────────────────────────────────────
export const zBranding = z.object({ clinicName: z.string(), logoUrl: z.string().nullable(), accentColor: z.string().nullable() });

/** The clinic's name, logo (short-lived signed URL) and accent colour; null values mean the Nacre defaults. */
export async function brandingOf(ctx: Pick<ActionContext, 'tx' | 'services'>, orgId: string, clinicId: string | null) {
  const [clinic] = clinicId ? await ctx.tx.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, clinicId)) : [];
  const s = await planSettings(ctx, orgId, clinicId);
  let logoUrl: string | null = null;
  if (s?.logoObjectId) {
    const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, s.logoObjectId), eq(storedObjects.status, 'available'), isNull(storedObjects.deletedAt)));
    if (o) {
      const variant = ['w256.webp', 'w256.avif'].find((v) => o.derivatives.some((d) => d.variant === v)) ?? 'original';
      logoUrl = signFileUrl(ctx.services.config.secretKey, o.id, variant, ctx.services.now(), 3600).url;
    }
  }
  return { clinicName: clinic?.name ?? '', logoUrl, accentColor: s?.accentColor ?? null };
}

// ── Charges and progress ───────────────────────────────────────────────────────────────
export async function planCharges(tx: Tx, planId: string): Promise<ChargeRow[]> {
  return tx
    .select()
    .from(paymentCharges)
    .where(and(eq(paymentCharges.sourceType, 'beauty_plan'), eq(paymentCharges.sourceId, planId), isNull(paymentCharges.deletedAt)))
    .orderBy(asc(paymentCharges.createdAt), asc(paymentCharges.id));
}

export const OPEN_CHARGE_STATUSES: readonly ChargeRow['status'][] = ['pending', 'requires_action', 'failed', 'processing'];

/** Gross collected (charges that were paid at some point) and refunded, over every charge of the plan. */
export function collected(charges: readonly ChargeRow[]) {
  const paid = charges.filter((c) => c.paidAt !== null);
  return { paidCents: paid.reduce((n, c) => n + c.amountCents, 0), refundedCents: paid.reduce((n, c) => n + c.refundedCents, 0) };
}

/** Sessions done (completed) per step. */
export async function progressOf(tx: Tx, planId: string): Promise<Map<string, { done: number; linked: number; sessionIds: string[] }>> {
  const rows = await tx
    .select({ itemId: beautyPlanItemSessions.itemId, sessionId: beautyPlanItemSessions.sessionId, status: treatmentSessions.status })
    .from(beautyPlanItemSessions)
    .innerJoin(treatmentSessions, eq(treatmentSessions.id, beautyPlanItemSessions.sessionId))
    .where(and(eq(beautyPlanItemSessions.planId, planId), isNull(beautyPlanItemSessions.deletedAt), isNull(treatmentSessions.deletedAt)));
  const out = new Map<string, { done: number; linked: number; sessionIds: string[] }>();
  for (const r of rows) {
    const cur = out.get(r.itemId) ?? { done: 0, linked: 0, sessionIds: [] };
    cur.linked += 1;
    if (r.status === 'completed') cur.done += 1;
    cur.sessionIds.push(r.sessionId);
    out.set(r.itemId, cur);
  }
  return out;
}

// ── The patient's view (portal and public link) ───────────────────────────────────────
const zMoney = z.object({ amountCents: z.number().int(), currency: z.string() });
const zRegion = z.object({ id: z.string(), label: z.string() });

export const zPatientPlanCharge = z.object({
  id: zId(),
  description: z.string(),
  amount: zMoney,
  status: zPatientChargeStatus,
  lastAttemptFailed: z.boolean(),
  /** The public payment page, only while it can be paid. */
  payUrl: z.string().nullable(),
  stepId: zId().nullable(),
  option: z.enum(['cash', 'card', 'per_step']).nullable(),
  expiresAt: zIso(),
  paidAt: zIso().nullable(),
});

export const zPatientPlan = z.object({
  planId: zId(),
  patientId: zId(),
  version: z.number().int(),
  status: zPlanStatus,
  /** The clinic is revising the plan: what is shown is the last version sent (it cannot be accepted). */
  underRevision: z.boolean(),
  branding: zBranding,
  patientFirstName: z.string(),
  professionalName: z.string(),
  title: z.string(),
  intro: z.string().nullable(),
  goals: z.array(z.object({ title: z.string(), description: z.string().nullable() })),
  steps: z.array(
    z.object({
      id: zId(),
      position: z.number().int(),
      title: z.string(),
      description: z.string().nullable(),
      procedureName: z.string().nullable(),
      regions: z.array(zRegion),
      plannedFor: z.string().nullable(),
      sessions: z.number().int(),
      sessionsDone: z.number().int(),
      price: zMoney,
    }),
  ),
  /** Every region the plan touches (the illustration, always labelled "simulação ilustrativa"). */
  regions: z.array(zRegion),
  considerations: z.string().nullable(),
  closingNote: z.string().nullable(),
  total: zMoney,
  discount: zMoney,
  investment: zMoney,
  validUntil: z.string().nullable(),
  /** Past its validity (it can no longer be accepted). */
  expired: z.boolean(),
  options: z.object({
    methods: z.array(z.enum(['pix', 'boleto', 'card'])),
    cash: z.object({ price: zMoney, discountBps: z.number().int(), methods: z.array(z.enum(['pix', 'boleto'])) }).nullable(),
    card: z.object({ maxInstallments: z.number().int(), installment: zMoney, firstInstallment: zMoney }).nullable(),
    perStep: z.array(z.object({ stepId: zId(), title: z.string(), amount: zMoney })).nullable(),
  }),
  acceptance: z.object({ accepted: z.boolean(), acceptedAt: zIso().nullable(), acceptedVersion: z.number().int().nullable(), canAccept: z.boolean() }),
  payment: z.object({
    status: zPlanPaymentStatus,
    option: z.enum(['cash', 'card', 'per_step']).nullable(),
    target: zMoney.nullable(),
    paid: zMoney,
    refunded: zMoney,
    /** What earlier versions already collected (taken off this version's amounts). */
    credit: zMoney,
    canPay: z.boolean(),
    charges: z.array(zPatientPlanCharge),
  }),
});
export type PatientPlan = z.input<typeof zPatientPlan>;

const regionLabel = (id: string, locale: Locale) => REGIONS.find((r) => r.id === id)?.label[locale] ?? id.replace(/_/g, ' ');

export function patientChargeOut(ctx: Pick<ActionContext, 'services'>, c: ChargeRow): z.input<typeof zPatientPlanCharge> {
  const status = patientChargeStatus(c.status);
  const open = status === 'open' && c.expiresAt > ctx.services.now();
  const k = parseChargeKey(c.idempotencyKey);
  return {
    id: c.id,
    description: c.description,
    amount: { amountCents: c.amountCents, currency: c.currency },
    status: status === 'open' && !open ? 'expired' : status,
    lastAttemptFailed: c.status === 'failed',
    payUrl: open ? `${ctx.services.config.appUrl}/pagar/${c.linkToken}` : null,
    stepId: k?.part.startsWith('step-') ? k.part.slice(5) : null,
    option: k ? (k.part.startsWith('step-') ? 'per_step' : (k.part as 'cash' | 'card')) : null,
    expiresAt: iso(c.expiresAt),
    paidAt: isoOrNull(c.paidAt),
  };
}

/** Net collected by charges of versions before `version` (credit for the current one). */
export function creditBefore(charges: readonly ChargeRow[], version: number): number {
  return charges.filter((c) => c.paidAt !== null && (parseChargeKey(c.idempotencyKey)?.version ?? 0) < version).reduce((n, c) => n + c.amountCents - c.refundedCents, 0);
}

export async function patientPlanView(
  ctx: Pick<ActionContext, 'tx' | 'services'>,
  p: PlanRow,
  v: { number: number; supersededAt: Date | null; snapshot: PlanSnapshot },
  o: { locale: Locale; patientFirstName: string },
): Promise<PatientPlan> {
  const s = v.snapshot;
  const money = (amountCents: number) => ({ amountCents, currency: s.currency });
  const progress = await progressOf(ctx.tx, p.id);
  const charges = await planCharges(ctx.tx, p.id);
  const today = ctx.services.now().toISOString().slice(0, 10);
  const expired = p.status === 'expired' || (!!s.validUntil && s.validUntil < today && !p.acceptedAt);
  const underRevision = !!v.supersededAt;
  const options = offeredOptions(s.payment.methods, s.payment.allowPerStep, s.steps.length);
  const card = options.includes('card') ? installments(s.investmentCents, s.payment.maxInstallments) : null;
  const acceptedHere = p.acceptedVersion === v.number && !underRevision;
  const credit = creditBefore(charges, v.number);
  const regionIds = [...new Set(s.steps.flatMap((x) => x.regionIds))];
  return {
    planId: p.id,
    patientId: p.patientId,
    version: v.number,
    status: p.status,
    underRevision,
    branding: await brandingOf(ctx, p.organizationId, p.clinicId),
    patientFirstName: o.patientFirstName,
    professionalName: s.professionalName,
    title: s.title,
    intro: s.intro,
    goals: s.goals,
    steps: s.steps.map((x) => ({
      id: x.id,
      position: x.position,
      title: x.title,
      description: x.description,
      procedureName: x.procedureName,
      regions: x.regionIds.map((id) => ({ id, label: regionLabel(id, o.locale) })),
      plannedFor: x.plannedFor,
      sessions: x.sessions,
      sessionsDone: Math.min(x.sessions, progress.get(x.id)?.done ?? 0),
      price: money(x.priceCents),
    })),
    regions: regionIds.map((id) => ({ id, label: regionLabel(id, o.locale) })),
    considerations: s.considerations,
    closingNote: s.closingNote,
    total: money(s.totalCents),
    discount: money(s.discountCents),
    investment: money(s.investmentCents),
    validUntil: s.validUntil,
    expired,
    options: {
      methods: s.payment.methods,
      cash: options.includes('cash') ? { price: money(cashPrice(s.investmentCents, s.payment.cashDiscountBps)), discountBps: s.payment.cashDiscountBps, methods: s.payment.methods.filter((m): m is 'pix' | 'boleto' => m !== 'card') } : null,
      card: card ? { maxInstallments: card.count, installment: money(card.eachCents), firstInstallment: money(card.firstCents) } : null,
      perStep: options.includes('per_step') ? stepShares(s.steps, s.investmentCents).map((x) => ({ stepId: x.id, title: s.steps.find((st) => st.id === x.id)!.title, amount: money(x.amountCents) })) : null,
    },
    acceptance: {
      accepted: acceptedHere,
      acceptedAt: acceptedHere ? isoOrNull(p.acceptedAt) : null,
      acceptedVersion: p.acceptedVersion,
      canAccept: !acceptedHere && !underRevision && !expired && (p.status === 'sent' || p.status === 'viewed'),
    },
    payment: {
      status: p.paymentStatus,
      option: p.paymentOption,
      target: p.targetCents === null ? null : money(p.targetCents),
      paid: money(p.paidCents),
      refunded: money(p.refundedCents),
      credit: money(credit),
      canPay: acceptedHere && s.investmentCents > credit && p.paymentStatus !== 'paid' && (p.status === 'accepted' || p.status === 'in_progress'),
      charges: charges.filter((c) => c.status !== 'canceled').map((c) => patientChargeOut(ctx, c)),
    },
  };
}

/** Plans of a patient that were sent at least once (what the patient may see), newest first. */
export async function sentPlansOf(tx: Tx, patientId: string): Promise<PlanRow[]> {
  return tx
    .select()
    .from(beautyPlans)
    .where(and(eq(beautyPlans.patientId, patientId), isNull(beautyPlans.deletedAt), sql`exists (select 1 from beauty_plan_versions v where v.plan_id = ${beautyPlans.id} and v.deleted_at is null)`))
    .orderBy(desc(beautyPlans.createdAt), desc(beautyPlans.id));
}
