import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { beautyPlanItems, beautyPlans, beautyPlanSettings, encodeCursor, newId, procedures, type BeautyPlanMethod } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { loadCountrySettings, organizationCountry, organizationCurrency } from '../../countries/index';
import { AppError } from '../../errors';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { zProductKind, zStockUnit } from './catalog';
import { openJson, sealJson } from './crypto';
import { assertPatientAccess, loadPatient, orgOf, ownScope, requireOn } from './shared';

/**
 * Beauty Plan drafts (hand-off "clinical"): a clinic-branded plan with goals, steps, dates, the
 * investment in the organization's currency and the payment options the clinic offers. Sending,
 * the patient's view, e-signature, payment and progress build on these drafts in the Beauty Plan
 * module (domain/beautyplan), which registers its lifecycle hooks here: changing a sent plan makes
 * it a draft again (a new version, the old acceptance link stops working) and cancelling a plan
 * invalidates what the patient could still act on.
 */
const TAGS = ['beauty_plans'];

export const PLAN_METHODS = ['pix', 'boleto', 'card'] as const;
export const zPlanStatus = z.enum(['draft', 'sent', 'viewed', 'accepted', 'in_progress', 'completed', 'declined', 'expired', 'cancelled']);
export const zPlanPaymentStatus = z.enum(['none', 'pending', 'partially_paid', 'paid', 'partially_refunded', 'refunded']);

const zGoal = z.object({ title: z.string().trim().min(1).max(160), description: z.string().trim().max(1000).nullish() });
const zItemIn = z.object({
  /** An existing step of this plan (kept, so its session links survive a revision); omit for a new step. */
  id: zId().nullish(),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullish(),
  procedureId: zId().nullish(),
  productKind: zProductKind().nullish(),
  regionIds: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20).default([]),
  quantity: z.number().positive().max(100_000).nullish(),
  unit: zStockUnit().nullish(),
  plannedFor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  sessions: z.number().int().min(1).max(50).default(1),
  priceCents: z.number().int().min(0).max(100_000_000),
});
const zPaymentIn = z.object({
  methods: z.array(z.enum(PLAN_METHODS)).min(1).max(3),
  maxInstallments: z.number().int().min(1).max(36),
  /** Discount for paying the whole plan at once by Pix or boleto, in basis points (500 = 5%). */
  cashDiscountBps: z.number().int().min(0).max(5000),
  allowPerStep: z.boolean(),
});
const zContentIn = {
  title: z.string().trim().min(1).max(160),
  intro: z.string().trim().max(4000).nullish(),
  goals: z.array(zGoal).max(12).default([]),
  considerations: z.string().trim().max(4000).nullish(),
  closingNote: z.string().trim().max(2000).nullish(),
  items: z.array(zItemIn).max(40).default([]),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  /** The payment options offered (defaults: the clinic's Beauty Plan settings). */
  payment: zPaymentIn.optional(),
};

export interface PlanContent {
  intro: string | null;
  goals: { title: string; description: string | null }[];
  considerations: string | null;
  closingNote: string | null;
}

const zMoney = z.object({ amountCents: z.number().int(), currency: z.string() });

export const zPlan = z.object({
  id: zId(),
  patientId: zId(),
  clinicId: zId(),
  professionalId: zId(),
  status: zPlanStatus,
  title: z.string(),
  intro: z.string().nullable(),
  goals: z.array(z.object({ title: z.string(), description: z.string().nullable() })),
  considerations: z.string().nullable(),
  closingNote: z.string().nullable(),
  items: z.array(
    z.object({
      id: zId(),
      position: z.number().int(),
      title: z.string(),
      description: z.string().nullable(),
      procedureId: zId().nullable(),
      productKind: zProductKind().nullable(),
      regionIds: z.array(z.string()),
      quantity: z.number().nullable(),
      unit: zStockUnit().nullable(),
      plannedFor: z.string().nullable(),
      sessions: z.number().int(),
      price: zMoney,
    }),
  ),
  total: zMoney,
  discount: zMoney,
  investment: zMoney,
  validUntil: z.string().nullable(),
  version: z.number().int(),
  payment: z.object({
    methods: z.array(z.enum(PLAN_METHODS)),
    maxInstallments: z.number().int(),
    cashDiscountBps: z.number().int(),
    allowPerStep: z.boolean(),
    option: z.enum(['cash', 'card', 'per_step']).nullable(),
    status: zPlanPaymentStatus,
    target: zMoney.nullable(),
    paid: zMoney,
    refunded: zMoney,
  }),
  faceAnalysisId: zId().nullable(),
  sentChannel: z.enum(['whatsapp', 'email', 'portal']).nullable(),
  acceptedVersion: z.number().int().nullable(),
  sentAt: zIso().nullable(),
  viewedAt: zIso().nullable(),
  decidedAt: zIso().nullable(),
  acceptedAt: zIso().nullable(),
  startedAt: zIso().nullable(),
  completedAt: zIso().nullable(),
  archived: z.boolean(),
  deletionReason: z.string().nullable(),
  createdAt: zIso(),
  updatedAt: zIso(),
});

export type PlanRow = typeof beautyPlans.$inferSelect;
export type PlanItemRow = typeof beautyPlanItems.$inferSelect;

export async function planItems(ctx: Pick<ActionContext, 'tx'>, planId: string): Promise<PlanItemRow[]> {
  return ctx.tx.select().from(beautyPlanItems).where(and(eq(beautyPlanItems.planId, planId), isNull(beautyPlanItems.deletedAt))).orderBy(asc(beautyPlanItems.position));
}

export async function openPlanContent(ctx: Pick<ActionContext, 'services'>, p: PlanRow): Promise<PlanContent> {
  return (await openJson<PlanContent>(ctx.services.crypto, 'beauty_plans', 'content', p.id, p.contentCiphertext)) ?? { intro: null, goals: [], considerations: null, closingNote: null };
}

export async function planView(ctx: Pick<ActionContext, 'tx' | 'services'>, p: PlanRow) {
  const items = await planItems(ctx, p.id);
  const content = await openPlanContent(ctx, p);
  const money = (amountCents: number) => ({ amountCents, currency: p.currency });
  return {
    id: p.id,
    patientId: p.patientId,
    clinicId: p.clinicId,
    professionalId: p.professionalId,
    status: p.status,
    title: p.title,
    ...content,
    items: items.map((i) => ({
      id: i.id,
      position: i.position,
      title: i.title,
      description: i.description,
      procedureId: i.procedureId,
      productKind: i.productKind,
      regionIds: i.regionIds,
      quantity: i.quantity === null ? null : Number(i.quantity),
      unit: i.unit,
      plannedFor: i.plannedFor,
      sessions: i.sessions,
      price: money(i.priceCents),
    })),
    total: money(p.totalCents),
    discount: money(p.discountCents),
    investment: money(p.totalCents - p.discountCents),
    validUntil: p.validUntil,
    version: p.version,
    payment: {
      methods: p.paymentMethods,
      maxInstallments: p.maxInstallments,
      cashDiscountBps: p.cashDiscountBps,
      allowPerStep: p.allowPerStep,
      option: p.paymentOption,
      status: p.paymentStatus,
      target: p.targetCents === null ? null : money(p.targetCents),
      paid: money(p.paidCents),
      refunded: money(p.refundedCents),
    },
    faceAnalysisId: p.faceAnalysisId,
    sentChannel: p.sentChannel,
    acceptedVersion: p.acceptedVersion,
    sentAt: isoOrNull(p.sentAt),
    viewedAt: isoOrNull(p.viewedAt),
    decidedAt: isoOrNull(p.decidedAt),
    acceptedAt: isoOrNull(p.acceptedAt),
    startedAt: isoOrNull(p.startedAt),
    completedAt: isoOrNull(p.completedAt),
    archived: p.deletedAt !== null,
    deletionReason: p.deletionReason,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

// ── Lifecycle hooks (registered by the Beauty Plan module) ─────────────────────────────────
export interface PlanLifecycle {
  /** A sent plan is about to change: invalidate its acceptance link and unpaid charges, record the revision. */
  revise(ctx: ActionContext, plan: PlanRow): Promise<void>;
  /** A plan was cancelled: invalidate what the patient could still act on. */
  cancelled(ctx: ActionContext, plan: PlanRow, reason: string): Promise<void>;
  /** A draft was created or edited (the timeline). */
  saved(ctx: ActionContext, plan: PlanRow, created: boolean): Promise<void>;
}
let lifecycle: PlanLifecycle | null = null;
export function registerPlanLifecycle(l: PlanLifecycle): void {
  lifecycle = l;
}

/** Statuses in which the plan can no longer change. */
export const FINAL_PLAN_STATUSES: readonly PlanRow['status'][] = ['cancelled', 'completed'];

// ── Payment options: the clinic's defaults, within the country's limits ─────────────────────
export interface PaymentOptions {
  readonly methods: BeautyPlanMethod[];
  readonly maxInstallments: number;
  readonly cashDiscountBps: number;
  readonly allowPerStep: boolean;
}

/** The clinic's Beauty Plan settings (the unit's, else the organization's), or null. */
export async function planSettings(ctx: Pick<ActionContext, 'tx'>, orgId: string, clinicId: string | null) {
  const rows = await ctx.tx
    .select()
    .from(beautyPlanSettings)
    .where(and(eq(beautyPlanSettings.organizationId, orgId), isNull(beautyPlanSettings.deletedAt), clinicId ? sql`(${beautyPlanSettings.clinicId} = ${clinicId} or ${beautyPlanSettings.clinicId} is null)` : isNull(beautyPlanSettings.clinicId)));
  return rows.find((r) => r.clinicId === clinicId) ?? rows.find((r) => r.clinicId === null) ?? null;
}

/** The country's card instalment limit for the organization. */
export async function countryInstallments(ctx: Pick<ActionContext, 'tx'>, orgId: string): Promise<number> {
  return (await loadCountrySettings(ctx.tx, await organizationCountry(ctx.tx, orgId))).maxInstallments;
}

async function paymentOptionsFor(ctx: ActionContext, orgId: string, clinicId: string, given: z.infer<typeof zPaymentIn> | undefined): Promise<PaymentOptions> {
  const max = await countryInstallments(ctx, orgId);
  if (given) {
    if (given.maxInstallments > max) throw new AppError('validation_failed', { details: { fields: { 'payment.maxInstallments': 'exceeds_country_max' }, max } });
    return { methods: [...new Set(given.methods)], maxInstallments: given.methods.includes('card') ? given.maxInstallments : 1, cashDiscountBps: given.cashDiscountBps, allowPerStep: given.allowPerStep };
  }
  const s = await planSettings(ctx, orgId, clinicId);
  const methods = s?.paymentMethods ?? ['pix', 'boleto', 'card'];
  return { methods, maxInstallments: methods.includes('card') ? Math.min(s?.maxInstallments ?? max, max) : 1, cashDiscountBps: s?.cashDiscountBps ?? 0, allowPerStep: s?.allowPerStep ?? false };
}

async function writeItems(ctx: ActionContext, plan: PlanRow, items: z.infer<typeof zItemIn>[]) {
  const orgId = orgOf(ctx);
  for (const i of items) {
    if (i.procedureId) {
      const [proc] = await ctx.tx.select({ id: procedures.id }).from(procedures).where(and(eq(procedures.id, i.procedureId), eq(procedures.organizationId, orgId), isNull(procedures.deletedAt)));
      if (!proc) throw new AppError('not_found', { details: { resource: 'procedure' } });
    }
  }
  const existing = await planItems(ctx, plan.id);
  const keep = new Set(items.map((i) => i.id).filter((x): x is string => !!x));
  if (keep.size !== items.filter((i) => i.id).length) throw new AppError('validation_failed', { details: { fields: { items: 'duplicate_step' } } });
  for (const id of keep) if (!existing.some((e) => e.id === id)) throw new AppError('not_found', { details: { resource: 'plan_step' } });
  const now = ctx.services.now();
  const removed = existing.filter((e) => !keep.has(e.id));
  if (removed.length) {
    await ctx.tx
      .update(beautyPlanItems)
      .set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'removed_from_plan' })
      .where(and(eq(beautyPlanItems.planId, plan.id), isNull(beautyPlanItems.deletedAt), sql`${beautyPlanItems.id} in (${sql.join(removed.map((r) => sql`${r.id}::uuid`), sql`, `)})`));
  }
  // Kept steps move out of the way first (positions are unique among live steps).
  if (keep.size) await ctx.tx.update(beautyPlanItems).set({ position: sql`${beautyPlanItems.position} + 1000` }).where(and(eq(beautyPlanItems.planId, plan.id), isNull(beautyPlanItems.deletedAt)));
  let position = 0;
  for (const i of items) {
    const values = {
      position: position++,
      title: i.title,
      description: i.description ?? null,
      procedureId: i.procedureId ?? null,
      productKind: i.productKind ?? null,
      regionIds: i.regionIds,
      quantity: i.quantity === null || i.quantity === undefined ? null : String(i.quantity),
      unit: i.unit ?? null,
      plannedFor: i.plannedFor ?? null,
      sessions: i.sessions,
      priceCents: i.priceCents,
    };
    if (i.id) await ctx.tx.update(beautyPlanItems).set(values).where(eq(beautyPlanItems.id, i.id));
    else await ctx.tx.insert(beautyPlanItems).values({ id: newId(), planId: plan.id, organizationId: orgId, ...values });
  }
  return items.reduce((n, i) => n + i.priceCents, 0);
}

export const createPlan = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'beauty_plans.create',
  method: 'POST',
  path: '/beauty-plans',
  summary: S('Criar Beauty Plan (rascunho)', 'Create a Beauty Plan (draft)', 'Crear Beauty Plan (borrador)'),
  tags: TAGS,
  permission: 'plans.plan.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ patientId: zId(), ...zContentIn, faceAnalysisId: zId().nullish() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const total = input.items.reduce((n, i) => n + i.priceCents, 0);
    if (input.discountCents > total) throw new AppError('validation_failed', { details: { fields: { discountCents: 'exceeds_total' } } });
    if (input.items.some((i) => i.id)) throw new AppError('validation_failed', { details: { fields: { items: 'new_plan_steps_have_no_id' } } });
    if (input.faceAnalysisId) {
      const r = await ctx.tx.execute(sql`select 1 from face_analyses where id = ${input.faceAnalysisId} and patient_id = ${p.id} and organization_id = ${p.organizationId} and deleted_at is null`);
      if (r.rows.length === 0) throw new AppError('not_found', { details: { resource: 'face_analysis' } });
    }
    const clinicId = ctx.tenant.clinicId!;
    const pay = await paymentOptionsFor(ctx, p.organizationId, clinicId, input.payment);
    const id = newId();
    const content: PlanContent = { intro: input.intro ?? null, goals: input.goals.map((g) => ({ title: g.title, description: g.description ?? null })), considerations: input.considerations ?? null, closingNote: input.closingNote ?? null };
    const [row] = await ctx.tx
      .insert(beautyPlans)
      .values({
        id,
        organizationId: p.organizationId,
        clinicId,
        patientId: p.id,
        professionalId: actor.userId,
        title: input.title,
        contentCiphertext: sealJson(ctx.services.crypto, 'beauty_plans', 'content', id, content),
        currency: await organizationCurrency(ctx.tx, p.organizationId),
        totalCents: total,
        discountCents: input.discountCents,
        validUntil: input.validUntil ?? null,
        aiProposalId: ctx.aiProposalId,
        paymentMethods: pay.methods,
        maxInstallments: pay.maxInstallments,
        cashDiscountBps: pay.cashDiscountBps,
        allowPerStep: pay.allowPerStep,
        faceAnalysisId: input.faceAnalysisId ?? null,
      })
      .returning();
    await writeItems(ctx, row!, input.items);
    await lifecycle?.saved(ctx, row!, true);
    return planView(ctx, row!);
  },
});

export async function loadPlan(ctx: Pick<ActionContext, 'tx' | 'tenant'>, planId: string, lock = false, includeArchived = false) {
  const q = ctx.tx.select().from(beautyPlans).where(and(eq(beautyPlans.id, planId), eq(beautyPlans.organizationId, orgOf(ctx)), includeArchived ? undefined : isNull(beautyPlans.deletedAt)));
  const [p] = lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'beauty_plan' } });
  return p;
}

export const getPlan = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'beauty_plans.get',
  method: 'GET',
  path: '/beauty-plans/{planId}',
  summary: S('Beauty Plan', 'Beauty Plan', 'Beauty Plan'),
  tags: TAGS,
  permission: 'plans.plan.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ planId: zId() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const p = await loadPlan(ctx, input.planId, false, true);
    requireOn(ctx, 'plans.plan.read', p.clinicId, p.professionalId);
    return planView(ctx, p);
  },
});

export const listPatientPlans = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'beauty_plans.by_patient',
  method: 'GET',
  path: '/patients/{patientId}/beauty-plans',
  summary: S('Beauty Plans do paciente', 'Patient Beauty Plans', 'Beauty Plans del paciente'),
  tags: TAGS,
  permission: 'plans.plan.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), archived: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zPlan), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, 'plans.plan.read', p);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const orgId = orgOf(ctx);
    const wide = ctx.perms!.can('plans.plan.read', { kind: 'organization', orgId }) || (!!ctx.tenant.clinicId && ctx.perms!.can('plans.plan.read', { kind: 'clinic', orgId, clinicId: ctx.tenant.clinicId }));
    const rows = await ctx.tx
      .select()
      .from(beautyPlans)
      .where(
        and(
          eq(beautyPlans.patientId, p.id),
          input.archived === 'true' ? sql`${beautyPlans.deletedAt} is not null` : isNull(beautyPlans.deletedAt),
          wide ? undefined : eq(beautyPlans.professionalId, actor.userId),
          cursor ? sql`(${beautyPlans.createdAt}, ${beautyPlans.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(beautyPlans.createdAt), desc(beautyPlans.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const items = [];
    for (const r of page) items.push(await planView(ctx, r));
    return { items, nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const updatePlan = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'beauty_plans.update',
  method: 'PUT',
  path: '/beauty-plans/{planId}',
  summary: S(
    'Editar Beauty Plan (um plano já enviado vira uma nova versão)',
    'Edit a Beauty Plan (a plan already sent becomes a new version)',
    'Editar Beauty Plan (un plan ya enviado se convierte en una nueva versión)',
  ),
  tags: TAGS,
  permission: 'plans.plan.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ planId: zId(), ...zContentIn }),
  output: zPlan,
  handler: async (ctx, input) => {
    const p = await loadPlan(ctx, input.planId, true);
    requireOn(ctx, 'plans.plan.write', p.clinicId, p.professionalId);
    if (FINAL_PLAN_STATUSES.includes(p.status)) throw new AppError('invalid_state', { details: { status: p.status } });
    const total = input.items.reduce((n, i) => n + i.priceCents, 0);
    if (input.discountCents > total) throw new AppError('validation_failed', { details: { fields: { discountCents: 'exceeds_total' } } });
    if (p.status !== 'draft') {
      if (!lifecycle) throw new AppError('invalid_state', { details: { status: p.status } });
      await lifecycle.revise(ctx, p);
    }
    await writeItems(ctx, p, input.items);
    const pay = input.payment ? await paymentOptionsFor(ctx, p.organizationId, p.clinicId, input.payment) : null;
    const content: PlanContent = { intro: input.intro ?? null, goals: input.goals.map((g) => ({ title: g.title, description: g.description ?? null })), considerations: input.considerations ?? null, closingNote: input.closingNote ?? null };
    const [row] = await ctx.tx
      .update(beautyPlans)
      .set({
        title: input.title,
        contentCiphertext: sealJson(ctx.services.crypto, 'beauty_plans', 'content', p.id, content),
        totalCents: total,
        discountCents: input.discountCents,
        validUntil: input.validUntil ?? null,
        version: sql`${beautyPlans.version} + 1`,
        ...(pay ? { paymentMethods: pay.methods, maxInstallments: pay.maxInstallments, cashDiscountBps: pay.cashDiscountBps, allowPerStep: pay.allowPerStep } : {}),
      })
      .where(eq(beautyPlans.id, p.id))
      .returning();
    await lifecycle?.saved(ctx, row!, false);
    return planView(ctx, row!);
  },
});

export const cancelPlan = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'beauty_plans.cancel',
  method: 'POST',
  path: '/beauty-plans/{planId}/cancel',
  summary: S('Cancelar Beauty Plan', 'Cancel a Beauty Plan', 'Cancelar Beauty Plan'),
  tags: TAGS,
  permission: 'plans.plan.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), reason: zReason() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const p = await loadPlan(ctx, input.planId, true);
    requireOn(ctx, 'plans.plan.write', p.clinicId, p.professionalId);
    if (FINAL_PLAN_STATUSES.includes(p.status)) throw new AppError('invalid_state', { details: { status: p.status } });
    const [row] = await ctx.tx.update(beautyPlans).set({ status: 'cancelled', decidedAt: ctx.services.now() }).where(eq(beautyPlans.id, p.id)).returning();
    await lifecycle?.cancelled(ctx, row!, input.reason);
    await ctx.audit({ action: 'beauty_plans.cancel', targetType: 'beauty_plan', targetId: p.id, reason: input.reason, before: { status: p.status } });
    return planView(ctx, row!);
  },
});

export const planActions = [createPlan, getPlan, listPatientPlans, updatePlan, cancelPlan];
