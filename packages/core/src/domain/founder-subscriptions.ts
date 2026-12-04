import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  newId,
  organizations,
  plans,
  promoCodePlans,
  promoCodes,
  promoLinks,
  redemptions,
  subscriptionEntitlementOverrides,
  subscriptions,
  type Tx,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { applyDiscount, monthlyEquivalent } from '../money/index';
import { entitlementDefinition } from '../entitlements/catalog';
import { resolveEntitlements } from '../entitlements/resolve';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, zId, zIso, zPageInput, zReason } from './shared';
import { purchasablePlan } from './founder-plans';

const TAGS = ['founder', 'subscriptions'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };

export const zSubscription = z.object({
  id: zId(),
  organizationId: zId(),
  organizationName: z.string(),
  planId: zId(),
  planName: z.string(),
  status: z.enum(['trialing', 'active', 'past_due', 'paused', 'canceled', /* Build 4 */ 'incomplete', 'suspended']),
  billingCycle: z.enum(['monthly', 'annual']),
  currency: z.string(),
  unitPriceCents: z.number().int(),
  /** Net monthly-equivalent revenue (after any active discount). */
  mrrCents: z.number().int(),
  promoCode: z.string().nullable(),
  discountCyclesRemaining: z.number().int().nullable(),
  trialEndsAt: zIso().nullable(),
  startedAt: zIso(),
  currentPeriodEnd: zIso(),
  canceledAt: zIso().nullable(),
  provider: z.string().nullable(),
});

type SubRow = typeof subscriptions.$inferSelect;

export function netMrr(s: Pick<SubRow, 'unitPriceCents' | 'billingCycle' | 'discountKind' | 'discountPercentBp' | 'discountAmountCents' | 'discountCyclesRemaining' | 'status'>): number {
  if (s.status === 'trialing' || s.status === 'canceled' || s.status === 'paused') return 0;
  const discounted =
    s.discountKind && (s.discountCyclesRemaining === null || s.discountCyclesRemaining > 0)
      ? applyDiscount(
          s.unitPriceCents,
          s.discountKind === 'percent' ? { kind: 'percent', percentBp: s.discountPercentBp ?? 0 } : { kind: 'fixed', amountOffCents: s.discountAmountCents ?? 0 },
        )
      : s.unitPriceCents;
  return monthlyEquivalent(discounted, s.billingCycle);
}

async function loadSubs(tx: Tx, where: ReturnType<typeof and>, limit: number) {
  const rows = await tx
    .select({ s: subscriptions, orgName: organizations.name, planName: plans.name, code: promoCodes.code })
    .from(subscriptions)
    .innerJoin(organizations, eq(organizations.id, subscriptions.organizationId))
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .leftJoin(promoCodes, eq(promoCodes.id, subscriptions.promoCodeId))
    .where(where)
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(limit + 1);
  return {
    more: rows.length > limit,
    items: rows.slice(0, limit).map(({ s, orgName, planName, code }) => ({
      id: s.id,
      organizationId: s.organizationId,
      organizationName: orgName,
      planId: s.planId,
      planName,
      status: s.status,
      billingCycle: s.billingCycle,
      currency: s.currency,
      unitPriceCents: s.unitPriceCents,
      mrrCents: netMrr(s),
      promoCode: code,
      discountCyclesRemaining: s.discountCyclesRemaining,
      trialEndsAt: isoOrNull(s.trialEndsAt),
      startedAt: iso(s.startedAt),
      currentPeriodEnd: iso(s.currentPeriodEnd),
      canceledAt: isoOrNull(s.canceledAt),
      provider: s.provider,
      _createdAt: iso(s.createdAt),
    })),
  };
}

export const listSubscriptions = defineAction({
  ...platform,
  id: 'platform.subscription.list',
  method: 'GET',
  path: '/founder/subscriptions',
  summary: S('Listar assinaturas das clínicas', 'List clinic subscriptions', 'Listar suscripciones de las clínicas'),
  permission: 'platform.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    status: z.enum(['trialing', 'active', 'past_due', 'paused', 'canceled', /* Build 4 */ 'incomplete', 'suspended']).optional(),
    planId: zId().optional(),
    organizationId: zId().optional(),
  }),
  output: pageOutput(zSubscription),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const { items, more } = await loadSubs(
      ctx.tx,
      and(
        isNull(subscriptions.deletedAt),
        input.status ? eq(subscriptions.status, input.status) : undefined,
        input.planId ? eq(subscriptions.planId, input.planId) : undefined,
        input.organizationId ? eq(subscriptions.organizationId, input.organizationId) : undefined,
        cursor ? sql`(${subscriptions.createdAt}, ${subscriptions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
      ),
      limit,
    );
    const last = items[items.length - 1];
    return { items, nextCursor: more && last ? encodeCursor([last._createdAt, last.id]) : null };
  },
});

/**
 * Checks a promo code for a purchase (status, window, capacity, eligible plan, per-customer
 * limit, first purchase only). Returns the code row or throws `promo_invalid` with the reason.
 */
export async function validatePromo(tx: Tx, input: { code: string; planId: string; organizationId: string; now: Date }) {
  const [c] = await tx.select().from(promoCodes).where(and(eq(promoCodes.code, input.code.trim().toUpperCase()), isNull(promoCodes.deletedAt)));
  const fail = (reason: string): never => {
    throw new AppError('promo_invalid', { details: { reason } });
  };
  if (!c) return fail('unknown_code');
  if (c.status !== 'active') fail('inactive');
  if (c.validFrom && c.validFrom > input.now) fail('not_started');
  if (c.validUntil && c.validUntil <= input.now) fail('expired');
  if (c.maxRedemptions !== null && c.redemptionsCount >= c.maxRedemptions) fail('exhausted');
  if (!c.allPlans) {
    const [ok] = await tx.select({ id: promoCodePlans.id }).from(promoCodePlans).where(and(eq(promoCodePlans.promoCodeId, c.id), eq(promoCodePlans.planId, input.planId), isNull(promoCodePlans.deletedAt)));
    if (!ok) fail('plan_not_eligible');
  }
  const used = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from redemptions where promo_code_id = ${c.id} and organization_id = ${input.organizationId}
      and status <> 'voided' and deleted_at is null`);
  if (Number(used.rows[0]?.n ?? 0) >= c.perCustomerLimit) fail('per_customer_limit');
  if (c.firstPurchaseOnly) {
    const prior = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from subscriptions where organization_id = ${input.organizationId} and deleted_at is null`);
    if (Number(prior.rows[0]?.n ?? 0) > 0) fail('not_first_purchase');
  }
  return c;
}

function addCycle(start: Date, cycle: 'monthly' | 'annual'): Date {
  const d = new Date(start);
  if (cycle === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

export const createSubscription = defineAction({
  ...platform,
  id: 'platform.subscription.create',
  method: 'POST',
  path: '/founder/subscriptions',
  summary: S('Assinar um plano para uma clínica', 'Subscribe a clinic to a plan', 'Suscribir una clínica a un plan'),
  permission: 'platform.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    organizationId: zId(),
    planId: zId(),
    billingCycle: z.enum(['monthly', 'annual']),
    promoCode: z.string().trim().max(40).optional(),
    promoLinkSlug: z.string().max(80).optional(),
    startTrial: z.boolean().default(true),
  }),
  output: zSubscription,
  handler: async (ctx, input) => {
    const now = ctx.services.now();
    const [org] = await ctx.tx.select().from(organizations).where(and(eq(organizations.id, input.organizationId), isNull(organizations.deletedAt)));
    if (!org) throw new AppError('not_found', { details: { resource: 'organization' } });
    const plan = await purchasablePlan(ctx.tx, input.planId, now);
    if (!plan) throw new AppError('plan_unavailable');
    const [live] = await ctx.tx.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.organizationId, org.id), isNull(subscriptions.deletedAt), sql`${subscriptions.status} <> 'canceled'`));
    if (live) throw new AppError('conflict', { details: { reason: 'organization_has_live_subscription', subscriptionId: live.id } });
    let promo: Awaited<ReturnType<typeof validatePromo>> | null = null;
    let linkId: string | null = null;
    if (input.promoLinkSlug) {
      const [link] = await ctx.tx.select().from(promoLinks).where(and(eq(promoLinks.slug, input.promoLinkSlug), isNull(promoLinks.deletedAt)));
      if (!link) throw new AppError('promo_invalid', { details: { reason: 'unknown_link' } });
      const [code] = await ctx.tx.select({ code: promoCodes.code }).from(promoCodes).where(eq(promoCodes.id, link.promoCodeId));
      if (input.promoCode && code && input.promoCode.toUpperCase() !== code.code) throw new AppError('promo_invalid', { details: { reason: 'link_code_mismatch' } });
      input.promoCode = code?.code;
      linkId = link.id;
    }
    if (input.promoCode) promo = await validatePromo(ctx.tx, { code: input.promoCode, planId: plan.id, organizationId: org.id, now });
    const trial = input.startTrial && plan.trialDays > 0;
    const unitPrice = input.billingCycle === 'monthly' ? plan.priceMonthlyCents : plan.priceAnnualCents;
    const trialEnds = trial ? new Date(now.getTime() + plan.trialDays * 86_400_000) : null;
    const id = newId();
    await ctx.tx.insert(subscriptions).values({
      id,
      organizationId: org.id,
      planId: plan.id,
      status: trial ? 'trialing' : 'active',
      billingCycle: input.billingCycle,
      currency: plan.currency,
      unitPriceCents: unitPrice,
      promoCodeId: promo?.id ?? null,
      discountKind: promo?.discountKind ?? null,
      discountPercentBp: promo?.percentBp ?? null,
      discountAmountCents: promo?.amountOffCents ?? null,
      discountCyclesRemaining: promo ? promo.durationCycles : null,
      trialEndsAt: trialEnds,
      startedAt: now,
      currentPeriodStart: now,
      currentPeriodEnd: trialEnds ?? addCycle(now, input.billingCycle),
    });
    if (promo) {
      // Capacity is enforced atomically: two clinics can never take the last redemption.
      const taken = await ctx.tx
        .update(promoCodes)
        .set({ redemptionsCount: sql`${promoCodes.redemptionsCount} + 1` })
        .where(and(eq(promoCodes.id, promo.id), sql`(${promoCodes.maxRedemptions} is null or ${promoCodes.redemptionsCount} < ${promoCodes.maxRedemptions})`))
        .returning({ id: promoCodes.id });
      if (!taken.length) throw new AppError('promo_invalid', { details: { reason: 'exhausted' } });
      await ctx.tx.insert(redemptions).values({
        id: newId(),
        promoCodeId: promo.id,
        promoLinkId: linkId,
        organizationId: org.id,
        subscriptionId: id,
        planId: plan.id,
        redeemedBy: ctx.actor?.userId ?? null,
        redeemedAt: now,
        discountKind: promo.discountKind,
        percentBp: promo.percentBp,
        amountOffCents: promo.amountOffCents,
        durationCycles: promo.durationCycles,
      });
      if (linkId) await ctx.tx.update(promoLinks).set({ conversionsCount: sql`${promoLinks.conversionsCount} + 1` }).where(eq(promoLinks.id, linkId));
    }
    const { items } = await loadSubs(ctx.tx, and(eq(subscriptions.id, id)), 1);
    const after = items[0]!;
    await ctx.audit({ action: 'platform.subscription.create', organizationId: org.id, targetType: 'subscription', targetId: id, after });
    return after;
  },
});

async function liveSub(tx: Tx, id: string) {
  const [s] = await tx.select().from(subscriptions).where(and(eq(subscriptions.id, id), isNull(subscriptions.deletedAt))).for('update');
  if (!s) throw new AppError('not_found', { details: { resource: 'subscription' } });
  return s;
}

async function subOut(ctx: ActionContext, id: string) {
  const { items } = await loadSubs(ctx.tx, and(eq(subscriptions.id, id)), 1);
  return items[0]!;
}

export const changeSubscriptionPlan = defineAction({
  ...platform,
  id: 'platform.subscription.change_plan',
  method: 'POST',
  path: '/founder/subscriptions/{subscriptionId}/change-plan',
  summary: S('Trocar o plano de uma clínica', 'Change a clinic’s plan', 'Cambiar el plan de una clínica'),
  permission: 'platform.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ subscriptionId: zId(), planId: zId(), billingCycle: z.enum(['monthly', 'annual']).optional() }),
  output: zSubscription,
  handler: async (ctx, input) => {
    const s = await liveSub(ctx.tx, input.subscriptionId);
    if (s.status === 'canceled') throw new AppError('conflict', { details: { reason: 'canceled' } });
    const plan = await purchasablePlan(ctx.tx, input.planId, ctx.services.now());
    if (!plan) throw new AppError('plan_unavailable');
    const before = await subOut(ctx, s.id);
    const cycle = input.billingCycle ?? s.billingCycle;
    await ctx.tx
      .update(subscriptions)
      .set({ planId: plan.id, billingCycle: cycle, unitPriceCents: cycle === 'monthly' ? plan.priceMonthlyCents : plan.priceAnnualCents, currency: plan.currency })
      .where(eq(subscriptions.id, s.id));
    const after = await subOut(ctx, s.id);
    await ctx.audit({ action: 'platform.subscription.change_plan', organizationId: s.organizationId, targetType: 'subscription', targetId: s.id, before, after });
    return after;
  },
});

export const setSubscriptionStatus = defineAction({
  ...platform,
  id: 'platform.subscription.set_status',
  method: 'POST',
  path: '/founder/subscriptions/{subscriptionId}/status',
  summary: S('Pausar, retomar ou cancelar uma assinatura', 'Pause, resume or cancel a subscription', 'Pausar, reanudar o cancelar una suscripción'),
  permission: 'platform.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ subscriptionId: zId(), status: z.enum(['active', 'paused', 'canceled']), reason: zReason() }),
  output: zSubscription,
  handler: async (ctx, input) => {
    const s = await liveSub(ctx.tx, input.subscriptionId);
    if (s.status === 'canceled') throw new AppError('conflict', { details: { reason: 'canceled' } });
    const before = await subOut(ctx, s.id);
    const now = ctx.services.now();
    await ctx.tx
      .update(subscriptions)
      .set(
        input.status === 'canceled'
          ? { status: 'canceled', canceledAt: now, endedAt: now, cancelReason: input.reason }
          : { status: input.status === 'active' && s.trialEndsAt && s.trialEndsAt > now ? 'trialing' : input.status },
      )
      .where(eq(subscriptions.id, s.id));
    const after = await subOut(ctx, s.id);
    await ctx.audit({ action: 'platform.subscription.set_status', organizationId: s.organizationId, targetType: 'subscription', targetId: s.id, reason: input.reason, before, after });
    return after;
  },
});

export const setSubscriptionOverrides = defineAction({
  ...platform,
  id: 'platform.subscription.set_overrides',
  method: 'PUT',
  path: '/founder/subscriptions/{subscriptionId}/overrides',
  summary: S('Ajustar recursos de uma assinatura', 'Adjust a subscription’s features', 'Ajustar los recursos de una suscripción'),
  permission: 'platform.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    subscriptionId: zId(),
    overrides: z
      .array(
        z.object({
          key: z.string().refine((k) => !!entitlementDefinition(k), 'unknown_entitlement'),
          enabled: z.boolean(),
          limitValue: z.number().int().min(0).nullable().optional(),
          reason: z.string().trim().max(300).optional(),
          expiresAt: zIso().nullable().optional(),
        }),
      )
      .max(50),
  }),
  output: z.object({ overrides: z.number().int() }),
  handler: async (ctx, input) => {
    const s = await liveSub(ctx.tx, input.subscriptionId);
    const now = ctx.services.now();
    const current = await ctx.tx.select().from(subscriptionEntitlementOverrides).where(and(eq(subscriptionEntitlementOverrides.subscriptionId, s.id), isNull(subscriptionEntitlementOverrides.deletedAt)));
    if (current.length) {
      await ctx.tx
        .update(subscriptionEntitlementOverrides)
        .set({ deletedAt: now, deletionReason: 'replaced' })
        .where(inArray(subscriptionEntitlementOverrides.id, current.map((c) => c.id)));
    }
    for (const o of input.overrides) {
      await ctx.tx.insert(subscriptionEntitlementOverrides).values({
        id: newId(),
        organizationId: s.organizationId,
        subscriptionId: s.id,
        entitlementKey: o.key,
        enabled: o.enabled,
        limitValue: o.limitValue ?? null,
        reason: o.reason ?? null,
        expiresAt: o.expiresAt ? new Date(o.expiresAt) : null,
      });
    }
    await ctx.audit({
      action: 'platform.subscription.set_overrides',
      organizationId: s.organizationId,
      targetType: 'subscription',
      targetId: s.id,
      before: current.map((c) => ({ key: c.entitlementKey, enabled: c.enabled, limitValue: c.limitValue })),
      after: input.overrides,
    });
    return { overrides: input.overrides.length };
  },
});

export const getSubscriptionOverrides = defineAction({
  ...platform,
  id: 'platform.subscription.get_overrides',
  method: 'GET',
  path: '/founder/subscriptions/{subscriptionId}/overrides',
  summary: S('Ajustes de recursos de uma assinatura', 'A subscription’s feature adjustments', 'Ajustes de recursos de una suscripción'),
  permission: 'platform.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ subscriptionId: zId() }),
  output: z.object({
    overrides: z.array(z.object({ key: z.string(), enabled: z.boolean(), limitValue: z.number().int().nullable(), reason: z.string().nullable(), expiresAt: zIso().nullable() })),
  }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(subscriptionEntitlementOverrides)
      .where(and(eq(subscriptionEntitlementOverrides.subscriptionId, input.subscriptionId), isNull(subscriptionEntitlementOverrides.deletedAt)))
      .orderBy(subscriptionEntitlementOverrides.entitlementKey);
    return { overrides: rows.map((o) => ({ key: o.entitlementKey, enabled: o.enabled, limitValue: o.limitValue, reason: o.reason, expiresAt: isoOrNull(o.expiresAt) })) };
  },
});

export const providerStatus = defineAction({
  ...platform,
  id: 'platform.billing.provider_status',
  method: 'GET',
  path: '/founder/billing/provider',
  summary: S('Estado do provedor de pagamentos', 'Payment provider status', 'Estado del proveedor de pagos'),
  permission: 'platform.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ connected: z.boolean(), provider: z.string().nullable(), capabilities: z.array(z.string()), checkedAt: zIso() }),
  handler: async (ctx) => {
    const s = await ctx.services.payments.status();
    return { ...s, capabilities: [...s.capabilities] };
  },
});

// ── The clinic's own view ─────────────────────────────────────────────────────────
const zEntitlementsOut = z.object({
  organizationId: zId(),
  subscription: z
    .object({ id: zId(), status: z.string(), planId: zId(), planName: z.string(), trialEndsAt: zIso().nullable() })
    .nullable(),
  enabled: z.record(z.string(), z.boolean()),
  limits: z.record(z.string(), z.number().int().nullable()),
});

export const getEntitlements = defineAction({
  id: 'billing.entitlement.get',
  method: 'GET',
  path: '/org/entitlements',
  summary: S('Recursos do plano da organização', 'The organization’s plan features', 'Recursos del plan de la organización'),
  tags: ['billing'],
  auth: 'session',
  tenant: 'organization',
  permission: 'billing.entitlement.read',
  scope: (_i, ctx) =>
    ctx.tenant.clinicId ? { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId } : { kind: 'organization', orgId: ctx.tenant.orgId as string },
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zEntitlementsOut,
  handler: async (ctx) => {
    const r = await resolveEntitlements(ctx.tx, ctx.tenant.orgId as string);
    return { ...r, subscription: r.subscription ? { ...r.subscription, trialEndsAt: isoOrNull(r.subscription.trialEndsAt) } : null };
  },
});

export const getOrgSubscription = defineAction({
  id: 'billing.subscription.get',
  method: 'GET',
  path: '/org/subscription',
  summary: S('Assinatura da organização', 'The organization’s subscription', 'Suscripción de la organización'),
  tags: ['billing'],
  auth: 'session',
  tenant: 'organization',
  permission: 'billing.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ subscription: zSubscription.nullable(), provider: z.object({ connected: z.boolean() }) }),
  handler: async (ctx) => {
    const { items } = await loadSubs(ctx.tx, and(eq(subscriptions.organizationId, ctx.tenant.orgId as string), isNull(subscriptions.deletedAt)), 1);
    const status = await ctx.services.payments.status();
    return { subscription: items[0] ?? null, provider: { connected: status.connected } };
  },
});

export const subscriptionActions = [
  listSubscriptions,
  createSubscription,
  changeSubscriptionPlan,
  setSubscriptionStatus,
  setSubscriptionOverrides,
  getSubscriptionOverrides,
  providerStatus,
  getEntitlements,
  getOrgSubscription,
];
