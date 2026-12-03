import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, planEntitlements, plans, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { ENTITLEMENTS, entitlementDefinition } from '../entitlements/catalog';
import { usageAmount } from '../money/index';
import { S, iso, isoOrNull, partialShape, zId, zIso, zReason } from './shared';

const TAGS = ['founder', 'plans'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };

export const zEntitlementInput = z.object({
  key: z.string().refine((k) => !!entitlementDefinition(k), 'unknown_entitlement'),
  enabled: z.boolean(),
  limitValue: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
});

const zPlanFields = {
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).nullable().optional(),
  priceMonthlyCents: z.number().int().min(0).max(100_000_000),
  priceAnnualCents: z.number().int().min(0).max(1_200_000_000),
  trialDays: z.number().int().min(0).max(365).default(0),
  visibility: z.enum(['public', 'hidden', 'promotional']).default('public'),
  status: z.enum(['draft', 'active']).default('draft'),
  availableFrom: zIso().nullable().optional(),
  availableUntil: zIso().nullable().optional(),
  displayOrder: z.number().int().min(0).max(10_000).default(0),
  promoLabel: z.string().trim().max(60).nullable().optional(),
  basePlanId: zId().nullable().optional(),
  entitlements: z.array(zEntitlementInput).max(ENTITLEMENTS.length).default([]),
};

export const zPlan = z.object({
  id: zId(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  currency: z.string(),
  priceMonthlyCents: z.number().int(),
  priceAnnualCents: z.number().int(),
  trialDays: z.number().int(),
  visibility: z.enum(['public', 'hidden', 'promotional']),
  status: z.enum(['draft', 'active', 'archived']),
  availableFrom: zIso().nullable(),
  availableUntil: zIso().nullable(),
  displayOrder: z.number().int(),
  promoLabel: z.string().nullable(),
  basePlanId: zId().nullable(),
  deleted: z.boolean(),
  entitlements: z.array(z.object({ key: z.string(), enabled: z.boolean(), limitValue: z.number().int().nullable() })),
  liveSubscriptions: z.number().int(),
  /** Estimated gross margin in basis points (price minus included usage at cost), or null when unknown. */
  estimatedMarginBp: z.number().int().nullable(),
  updatedAt: zIso(),
});
type PlanOut = z.input<typeof zPlan>;

async function loadPlans(tx: Tx, where: ReturnType<typeof and>): Promise<PlanOut[]> {
  const rows = await tx.select().from(plans).where(where).orderBy(asc(plans.displayOrder), asc(plans.name));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ents = await tx
    .select()
    .from(planEntitlements)
    .where(and(inArray(planEntitlements.planId, ids), isNull(planEntitlements.deletedAt)));
  const counts = await tx.execute<{ plan_id: string; n: number }>(sql`
    select plan_id, count(*)::int as n from subscriptions
    where plan_id in ${ids} and deleted_at is null and status <> 'canceled' group by plan_id`);
  const costs = await tx.execute<{ meter_key: string; unit_cost_cents: number; per_quantity: number }>(sql`
    select meter_key, unit_cost_cents, per_quantity from usage_prices
    where effective_until is null and deleted_at is null and country_code is null
      and meter_key in ('whatsapp.message.utility', 'ai.credit', 'face3d.reconstruction')`);
  const costOf = (meter: string, qty: number) => {
    const c = costs.rows.find((r) => r.meter_key === meter);
    return c ? usageAmount(qty, Number(c.unit_cost_cents), Number(c.per_quantity)) : 0;
  };
  const countBy = new Map(counts.rows.map((r) => [r.plan_id, Number(r.n)]));
  return rows.map((p) => {
    const list = ents.filter((e) => e.planId === p.id);
    const limit = (key: string): number | null | undefined => {
      const e = list.find((x) => x.entitlementKey === key);
      if (!e) return 0;
      return e.enabled ? e.limitValue : 0;
    };
    let margin: number | null = null;
    const wa = limit('limit.whatsapp_messages_month');
    const ai = limit('limit.ai_credits_month');
    const rec = limit('limit.reconstructions_3d_month');
    if (p.priceMonthlyCents > 0 && wa !== null && ai !== null && rec !== null) {
      const cost = costOf('whatsapp.message.utility', wa ?? 0) + costOf('ai.credit', ai ?? 0) + costOf('face3d.reconstruction', rec ?? 0);
      margin = Math.round(((p.priceMonthlyCents - cost) * 10_000) / p.priceMonthlyCents);
    }
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      currency: p.currency,
      priceMonthlyCents: p.priceMonthlyCents,
      priceAnnualCents: p.priceAnnualCents,
      trialDays: p.trialDays,
      visibility: p.visibility,
      status: p.status,
      availableFrom: isoOrNull(p.availableFrom),
      availableUntil: isoOrNull(p.availableUntil),
      displayOrder: p.displayOrder,
      promoLabel: p.promoLabel,
      basePlanId: p.basePlanId,
      deleted: p.deletedAt !== null,
      entitlements: list
        .map((e) => ({ key: e.entitlementKey, enabled: e.enabled, limitValue: e.limitValue }))
        .sort((a, b) => a.key.localeCompare(b.key)),
      liveSubscriptions: countBy.get(p.id) ?? 0,
      estimatedMarginBp: margin,
      updatedAt: iso(p.updatedAt),
    };
  });
}

async function onePlan(tx: Tx, id: string): Promise<PlanOut> {
  const [p] = await loadPlans(tx, and(eq(plans.id, id)));
  if (!p) throw new AppError('not_found', { details: { resource: 'plan' } });
  return p;
}

async function writeEntitlements(tx: Tx, planId: string, list: z.infer<typeof zEntitlementInput>[]): Promise<void> {
  const current = await tx.select().from(planEntitlements).where(and(eq(planEntitlements.planId, planId), isNull(planEntitlements.deletedAt)));
  const wanted = new Map(list.map((e) => [e.key, e]));
  for (const c of current) {
    const w = wanted.get(c.entitlementKey);
    if (!w) {
      await tx.update(planEntitlements).set({ deletedAt: new Date(), deletionReason: 'removed from plan' }).where(eq(planEntitlements.id, c.id));
    } else if (w.enabled !== c.enabled || (w.limitValue ?? null) !== c.limitValue) {
      await tx.update(planEntitlements).set({ enabled: w.enabled, limitValue: w.limitValue ?? null }).where(eq(planEntitlements.id, c.id));
    }
    wanted.delete(c.entitlementKey);
  }
  for (const w of wanted.values()) {
    await tx.insert(planEntitlements).values({ id: newId(), planId, entitlementKey: w.key, enabled: w.enabled, limitValue: w.limitValue ?? null });
  }
}

function validateWindow(from: string | null | undefined, until: string | null | undefined) {
  if (from && until && new Date(until) <= new Date(from)) {
    throw new AppError('validation_failed', { details: { fields: { availableUntil: 'must_be_after_available_from' } } });
  }
}

async function validateBasePlan(tx: Tx, basePlanId: string | null | undefined, selfId?: string) {
  if (!basePlanId) return;
  if (basePlanId === selfId) throw new AppError('validation_failed', { details: { fields: { basePlanId: 'self_reference' } } });
  const [b] = await tx.select({ id: plans.id }).from(plans).where(and(eq(plans.id, basePlanId), isNull(plans.deletedAt)));
  if (!b) throw new AppError('validation_failed', { details: { fields: { basePlanId: 'unknown_plan' } } });
}

export const listPlans = defineAction({
  ...platform,
  id: 'platform.plan.list',
  method: 'GET',
  path: '/founder/plans',
  summary: S('Listar planos', 'List plans', 'Listar planes'),
  permission: 'platform.plan.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ view: z.enum(['current', 'archived', 'deleted', 'all']).default('current') }),
  output: z.object({ items: z.array(zPlan), totals: z.object({ plans: z.number().int(), liveSubscriptions: z.number().int() }) }),
  handler: async (ctx, input) => {
    const where =
      input.view === 'deleted'
        ? and(isNotNull(plans.deletedAt))
        : input.view === 'archived'
          ? and(isNull(plans.deletedAt), eq(plans.status, 'archived'))
          : input.view === 'current'
            ? and(isNull(plans.deletedAt), sql`${plans.status} <> 'archived'`)
            : and(isNull(plans.deletedAt));
    const items = await loadPlans(ctx.tx, where);
    return { items, totals: { plans: items.length, liveSubscriptions: items.reduce((a, p) => a + p.liveSubscriptions, 0) } };
  },
});

export const getPlan = defineAction({
  ...platform,
  id: 'platform.plan.get',
  method: 'GET',
  path: '/founder/plans/{planId}',
  summary: S('Ver um plano', 'View a plan', 'Ver un plan'),
  permission: 'platform.plan.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ planId: zId() }),
  output: zPlan,
  handler: async (ctx, input) => onePlan(ctx.tx, input.planId),
});

export const createPlan = defineAction({
  ...platform,
  id: 'platform.plan.create',
  method: 'POST',
  path: '/founder/plans',
  summary: S('Criar um plano', 'Create a plan', 'Crear un plan'),
  permission: 'platform.plan.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zPlanFields),
  output: zPlan,
  handler: async (ctx, input) => {
    validateWindow(input.availableFrom, input.availableUntil);
    await validateBasePlan(ctx.tx, input.basePlanId);
    const id = newId();
    await ctx.tx.insert(plans).values({
      id,
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      priceMonthlyCents: input.priceMonthlyCents,
      priceAnnualCents: input.priceAnnualCents,
      trialDays: input.trialDays,
      visibility: input.visibility,
      status: input.status,
      availableFrom: input.availableFrom ? new Date(input.availableFrom) : null,
      availableUntil: input.availableUntil ? new Date(input.availableUntil) : null,
      displayOrder: input.displayOrder,
      promoLabel: input.promoLabel ?? null,
      basePlanId: input.basePlanId ?? null,
    });
    await writeEntitlements(ctx.tx, id, input.entitlements);
    const after = await onePlan(ctx.tx, id);
    await ctx.audit({ action: 'platform.plan.create', targetType: 'plan', targetId: id, after });
    return after;
  },
});

export const updatePlan = defineAction({
  ...platform,
  id: 'platform.plan.update',
  method: 'PATCH',
  path: '/founder/plans/{planId}',
  summary: S('Editar um plano', 'Edit a plan', 'Editar un plan'),
  permission: 'platform.plan.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ planId: zId() }).extend(partialShape(zPlanFields)),
  output: zPlan,
  handler: async (ctx, input) => {
    const before = await onePlan(ctx.tx, input.planId);
    if (before.deleted) throw new AppError('conflict', { details: { reason: 'deleted' } });
    validateWindow(input.availableFrom ?? before.availableFrom, input.availableUntil ?? before.availableUntil);
    await validateBasePlan(ctx.tx, input.basePlanId, input.planId);
    const patch: Partial<typeof plans.$inferInsert> = {};
    const assign = <K extends keyof typeof plans.$inferInsert>(k: K, v: (typeof plans.$inferInsert)[K] | undefined) => {
      if (v !== undefined) patch[k] = v;
    };
    assign('code', input.code);
    assign('name', input.name);
    assign('description', input.description);
    assign('priceMonthlyCents', input.priceMonthlyCents);
    assign('priceAnnualCents', input.priceAnnualCents);
    assign('trialDays', input.trialDays);
    assign('visibility', input.visibility);
    if (input.status !== undefined && before.status !== 'archived') patch.status = input.status;
    if (input.availableFrom !== undefined) patch.availableFrom = input.availableFrom ? new Date(input.availableFrom) : null;
    if (input.availableUntil !== undefined) patch.availableUntil = input.availableUntil ? new Date(input.availableUntil) : null;
    assign('displayOrder', input.displayOrder);
    assign('promoLabel', input.promoLabel);
    assign('basePlanId', input.basePlanId);
    if (Object.keys(patch).length) await ctx.tx.update(plans).set(patch).where(eq(plans.id, input.planId));
    if (input.entitlements) await writeEntitlements(ctx.tx, input.planId, input.entitlements);
    const after = await onePlan(ctx.tx, input.planId);
    await ctx.audit({ action: 'platform.plan.update', targetType: 'plan', targetId: input.planId, before, after });
    return after;
  },
});

export const duplicatePlan = defineAction({
  ...platform,
  id: 'platform.plan.duplicate',
  method: 'POST',
  path: '/founder/plans/{planId}/duplicate',
  summary: S('Duplicar um plano', 'Duplicate a plan', 'Duplicar un plan'),
  permission: 'platform.plan.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ planId: zId(), code: zPlanFields.code.optional(), name: zPlanFields.name.optional() }),
  output: zPlan,
  handler: async (ctx, input) => {
    const src = await onePlan(ctx.tx, input.planId);
    let code = input.code ?? `${src.code}-copia`;
    if (!input.code) {
      for (let i = 2; ; i++) {
        const [taken] = await ctx.tx.select({ id: plans.id }).from(plans).where(and(eq(plans.code, code), isNull(plans.deletedAt)));
        if (!taken) break;
        code = `${src.code}-copia-${i}`;
      }
    }
    const id = newId();
    await ctx.tx.insert(plans).values({
      id,
      code,
      name: input.name ?? `${src.name} (cópia)`,
      description: src.description,
      priceMonthlyCents: src.priceMonthlyCents,
      priceAnnualCents: src.priceAnnualCents,
      trialDays: src.trialDays,
      visibility: src.visibility,
      status: 'draft',
      availableFrom: src.availableFrom ? new Date(src.availableFrom) : null,
      availableUntil: src.availableUntil ? new Date(src.availableUntil) : null,
      displayOrder: src.displayOrder + 1,
      promoLabel: src.promoLabel,
      basePlanId: src.basePlanId,
    });
    await writeEntitlements(ctx.tx, id, src.entitlements);
    const after = await onePlan(ctx.tx, id);
    await ctx.audit({ action: 'platform.plan.duplicate', targetType: 'plan', targetId: id, metadata: { sourcePlanId: src.id }, after });
    return after;
  },
});

function lifecycle(id: string, path: string, summary: ReturnType<typeof S>, apply: (ctx: ActionContext, plan: PlanOut, reason?: string) => Promise<void>, withReason = false) {
  return defineAction({
    ...platform,
    id,
    method: 'POST',
    path,
    summary,
    permission: 'platform.plan.manage',
    audit: 'mutation',
    ai: 'propose',
    successStatus: 200,
    input: withReason ? z.object({ planId: zId(), reason: zReason() }) : z.object({ planId: zId(), reason: zReason().optional() }),
    output: zPlan,
    handler: async (ctx, input) => {
      const before = await onePlan(ctx.tx, input.planId);
      await apply(ctx, before, input.reason);
      const after = await onePlan(ctx.tx, input.planId);
      await ctx.audit({ action: id, targetType: 'plan', targetId: input.planId, before, after, reason: input.reason ?? null });
      return after;
    },
  });
}

export const archivePlan = lifecycle('platform.plan.archive', '/founder/plans/{planId}/archive', S('Arquivar um plano', 'Archive a plan', 'Archivar un plan'), async (ctx, plan) => {
  if (plan.deleted || plan.status === 'archived') throw new AppError('conflict', { details: { reason: 'not_archivable' } });
  await ctx.tx.update(plans).set({ status: 'archived', archivedAt: ctx.services.now(), archivedBy: ctx.actor?.userId ?? null }).where(eq(plans.id, plan.id));
});

export const unarchivePlan = lifecycle('platform.plan.unarchive', '/founder/plans/{planId}/unarchive', S('Desarquivar um plano', 'Unarchive a plan', 'Desarchivar un plan'), async (ctx, plan) => {
  if (plan.status !== 'archived') throw new AppError('conflict', { details: { reason: 'not_archived' } });
  await ctx.tx.update(plans).set({ status: 'draft', archivedAt: null, archivedBy: null }).where(eq(plans.id, plan.id));
});

export const deletePlan = lifecycle(
  'platform.plan.delete',
  '/founder/plans/{planId}/delete',
  S('Excluir um plano (vai para a lixeira, sempre recuperável)', 'Delete a plan (moves to trash, always restorable)', 'Eliminar un plan (va a la papelera, siempre recuperable)'),
  async (ctx, plan, reason) => {
    if (plan.deleted) throw new AppError('conflict', { details: { reason: 'already_deleted' } });
    if (plan.liveSubscriptions > 0) throw new AppError('conflict', { details: { reason: 'has_live_subscriptions', count: plan.liveSubscriptions } });
    await ctx.tx.update(plans).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: reason ?? null }).where(eq(plans.id, plan.id));
  },
  true,
);

export const restorePlan = lifecycle('platform.plan.restore', '/founder/plans/{planId}/restore', S('Restaurar um plano da lixeira', 'Restore a plan from the trash', 'Restaurar un plan de la papelera'), async (ctx, plan) => {
  if (!plan.deleted) throw new AppError('conflict', { details: { reason: 'not_deleted' } });
  const [clash] = await ctx.tx.select({ id: plans.id }).from(plans).where(and(eq(plans.code, plan.code), isNull(plans.deletedAt)));
  if (clash) throw new AppError('already_exists', { details: { field: 'code' } });
  await ctx.tx.update(plans).set({ deletedAt: null }).where(eq(plans.id, plan.id));
});

/** Plans a clinic can buy right now (active, public or promotional, inside the availability window). */
export async function purchasablePlan(tx: Tx, planId: string, now: Date) {
  const [p] = await tx.select().from(plans).where(and(eq(plans.id, planId), isNull(plans.deletedAt)));
  if (!p || p.status !== 'active') return null;
  if (p.availableFrom && p.availableFrom > now) return null;
  if (p.availableUntil && p.availableUntil <= now) return null;
  return p;
}

export const planActions = [listPlans, getPlan, createPlan, updatePlan, duplicatePlan, archivePlan, unarchivePlan, deletePlan, restorePlan];
