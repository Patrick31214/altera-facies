import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { beautyPlanItems, beautyPlans, encodeCursor, newId, procedures } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { organizationCurrency } from '../../countries/index';
import { AppError } from '../../errors';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { zProductKind, zStockUnit } from './catalog';
import { openJson, sealJson } from './crypto';
import { assertPatientAccess, loadPatient, orgOf, ownScope, requireOn } from './shared';

/**
 * Beauty Plan drafts (hand-off "clinical"): a clinic-branded plan with goals, steps, dates and the
 * investment in the organization's currency. Sending, the patient's view, e-signature and payment
 * build on these drafts in the Beauty Plan module.
 */
const TAGS = ['beauty_plans'];

const zGoal = z.object({ title: z.string().trim().min(1).max(160), description: z.string().trim().max(1000).nullish() });
const zItemIn = z.object({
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
const zContentIn = {
  title: z.string().trim().min(1).max(160),
  intro: z.string().trim().max(4000).nullish(),
  goals: z.array(zGoal).max(12).default([]),
  considerations: z.string().trim().max(4000).nullish(),
  closingNote: z.string().trim().max(2000).nullish(),
  items: z.array(zItemIn).max(40).default([]),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
};

interface PlanContent {
  intro: string | null;
  goals: { title: string; description: string | null }[];
  considerations: string | null;
  closingNote: string | null;
}

export const zPlan = z.object({
  id: zId(),
  patientId: zId(),
  clinicId: zId(),
  professionalId: zId(),
  status: z.enum(['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'cancelled']),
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
      price: z.object({ amountCents: z.number().int(), currency: z.string() }),
    }),
  ),
  total: z.object({ amountCents: z.number().int(), currency: z.string() }),
  discount: z.object({ amountCents: z.number().int(), currency: z.string() }),
  investment: z.object({ amountCents: z.number().int(), currency: z.string() }),
  validUntil: z.string().nullable(),
  version: z.number().int(),
  sentAt: zIso().nullable(),
  viewedAt: zIso().nullable(),
  decidedAt: zIso().nullable(),
  createdAt: zIso(),
  updatedAt: zIso(),
});

type PlanRow = typeof beautyPlans.$inferSelect;

export async function planView(ctx: Pick<ActionContext, 'tx' | 'services'>, p: PlanRow) {
  const items = await ctx.tx.select().from(beautyPlanItems).where(and(eq(beautyPlanItems.planId, p.id), isNull(beautyPlanItems.deletedAt))).orderBy(asc(beautyPlanItems.position));
  const content = (await openJson<PlanContent>(ctx.services.crypto, 'beauty_plans', 'content', p.id, p.contentCiphertext)) ?? { intro: null, goals: [], considerations: null, closingNote: null };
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
    sentAt: isoOrNull(p.sentAt),
    viewedAt: isoOrNull(p.viewedAt),
    decidedAt: isoOrNull(p.decidedAt),
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

async function writeItems(ctx: ActionContext, plan: PlanRow, items: z.infer<typeof zItemIn>[]) {
  const orgId = orgOf(ctx);
  for (const i of items) {
    if (i.procedureId) {
      const [proc] = await ctx.tx.select({ id: procedures.id }).from(procedures).where(and(eq(procedures.id, i.procedureId), eq(procedures.organizationId, orgId), isNull(procedures.deletedAt)));
      if (!proc) throw new AppError('not_found', { details: { resource: 'procedure' } });
    }
  }
  let position = 0;
  for (const i of items) {
    await ctx.tx.insert(beautyPlanItems).values({
      id: newId(),
      planId: plan.id,
      organizationId: orgId,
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
    });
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
  input: z.object({ patientId: zId(), ...zContentIn }),
  output: zPlan,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const total = input.items.reduce((n, i) => n + i.priceCents, 0);
    if (input.discountCents > total) throw new AppError('validation_failed', { details: { fields: { discountCents: 'exceeds_total' } } });
    const id = newId();
    const content: PlanContent = { intro: input.intro ?? null, goals: input.goals.map((g) => ({ title: g.title, description: g.description ?? null })), considerations: input.considerations ?? null, closingNote: input.closingNote ?? null };
    const [row] = await ctx.tx
      .insert(beautyPlans)
      .values({
        id,
        organizationId: p.organizationId,
        clinicId: ctx.tenant.clinicId!,
        patientId: p.id,
        professionalId: actor.userId,
        title: input.title,
        contentCiphertext: sealJson(ctx.services.crypto, 'beauty_plans', 'content', id, content),
        currency: await organizationCurrency(ctx.tx, p.organizationId),
        totalCents: total,
        discountCents: input.discountCents,
        validUntil: input.validUntil ?? null,
        aiProposalId: ctx.aiProposalId,
      })
      .returning();
    await writeItems(ctx, row!, input.items);
    return planView(ctx, row!);
  },
});

async function loadPlan(ctx: ActionContext, planId: string, lock = false) {
  const q = ctx.tx.select().from(beautyPlans).where(and(eq(beautyPlans.id, planId), eq(beautyPlans.organizationId, orgOf(ctx)), isNull(beautyPlans.deletedAt)));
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
    const p = await loadPlan(ctx, input.planId);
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
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zPlan), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'plans.plan.read', p);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const orgId = orgOf(ctx);
    const wide = ctx.perms!.can('plans.plan.read', { kind: 'organization', orgId }) || (!!ctx.tenant.clinicId && ctx.perms!.can('plans.plan.read', { kind: 'clinic', orgId, clinicId: ctx.tenant.clinicId }));
    const rows = await ctx.tx
      .select()
      .from(beautyPlans)
      .where(and(eq(beautyPlans.patientId, p.id), isNull(beautyPlans.deletedAt), wide ? undefined : eq(beautyPlans.professionalId, actor.userId), cursor ? sql`(${beautyPlans.createdAt}, ${beautyPlans.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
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
  summary: S('Editar Beauty Plan (rascunho)', 'Edit a Beauty Plan (draft)', 'Editar Beauty Plan (borrador)'),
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
    if (p.status !== 'draft') throw new AppError('invalid_state', { details: { status: p.status } });
    const total = input.items.reduce((n, i) => n + i.priceCents, 0);
    if (input.discountCents > total) throw new AppError('validation_failed', { details: { fields: { discountCents: 'exceeds_total' } } });
    await ctx.tx.update(beautyPlanItems).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced_in_draft' }).where(and(eq(beautyPlanItems.planId, p.id), isNull(beautyPlanItems.deletedAt)));
    await writeItems(ctx, p, input.items);
    const content: PlanContent = { intro: input.intro ?? null, goals: input.goals.map((g) => ({ title: g.title, description: g.description ?? null })), considerations: input.considerations ?? null, closingNote: input.closingNote ?? null };
    const [row] = await ctx.tx
      .update(beautyPlans)
      .set({ title: input.title, contentCiphertext: sealJson(ctx.services.crypto, 'beauty_plans', 'content', p.id, content), totalCents: total, discountCents: input.discountCents, validUntil: input.validUntil ?? null, version: sql`${beautyPlans.version} + 1` })
      .where(eq(beautyPlans.id, p.id))
      .returning();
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
    if (p.status === 'accepted' || p.status === 'cancelled') throw new AppError('invalid_state', { details: { status: p.status } });
    const [row] = await ctx.tx.update(beautyPlans).set({ status: 'cancelled', decidedAt: ctx.services.now() }).where(eq(beautyPlans.id, p.id)).returning();
    await ctx.audit({ action: 'beauty_plans.cancel', targetType: 'beauty_plan', targetId: p.id, reason: input.reason });
    return planView(ctx, row!);
  },
});

export const planActions = [createPlan, getPlan, listPatientPlans, updatePlan, cancelPlan];
