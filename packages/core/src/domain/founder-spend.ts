import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, spendKillSwitches, spendLimits, usagePrices, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { localizedText } from '../i18n/index';
import { METERS, isMeter } from '../spend/meters';
import { SPEND_TIME_ZONE } from '../spend/guard';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

const TAGS = ['founder', 'spend'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };
const zMeter = () => z.string().refine(isMeter, 'unknown_meter');

// ── Usage prices ──────────────────────────────────────────────────────────────────
const zUsagePrice = z.object({
  id: zId(),
  meterKey: z.string(),
  currency: z.string(),
  unitPriceCents: z.number().int(),
  unitCostCents: z.number().int(),
  perQuantity: z.number().int(),
  effectiveFrom: zIso(),
  effectiveUntil: zIso().nullable(),
  note: z.string().nullable(),
});

const priceOut = (p: typeof usagePrices.$inferSelect) => ({
  id: p.id,
  meterKey: p.meterKey,
  currency: p.currency,
  unitPriceCents: p.unitPriceCents,
  unitCostCents: p.unitCostCents,
  perQuantity: p.perQuantity,
  effectiveFrom: iso(p.effectiveFrom),
  effectiveUntil: isoOrNull(p.effectiveUntil),
  note: p.note,
});

export const listUsagePrices = defineAction({
  ...platform,
  id: 'platform.usage_price.list',
  method: 'GET',
  path: '/founder/usage-prices',
  summary: S('Preços de uso (WhatsApp, IA, 3D)', 'Usage prices (WhatsApp, AI, 3D)', 'Precios de uso (WhatsApp, IA, 3D)'),
  permission: 'platform.usage_price.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    meters: z.array(z.object({ key: z.string(), label: z.string(), unit: z.string(), current: zUsagePrice.nullable(), history: z.array(zUsagePrice) })),
  }),
  handler: async (ctx) => {
    const rows = await ctx.tx.select().from(usagePrices).where(and(isNull(usagePrices.deletedAt), isNull(usagePrices.countryCode))).orderBy(desc(usagePrices.effectiveFrom)).limit(1000);
    return {
      meters: METERS.map((m) => {
        const list = rows.filter((r) => r.meterKey === m.key);
        const current = list.find((r) => r.effectiveUntil === null) ?? null;
        return { key: m.key, label: localizedText(m.label, ctx.locale), unit: localizedText(m.unit, ctx.locale), current: current ? priceOut(current) : null, history: list.slice(0, 20).map(priceOut) };
      }),
    };
  },
});

export const setUsagePrice = defineAction({
  ...platform,
  id: 'platform.usage_price.set',
  method: 'POST',
  path: '/founder/usage-prices',
  summary: S('Definir o preço de um medidor de uso', 'Set the price of a usage meter', 'Definir el precio de un medidor de uso'),
  permission: 'platform.usage_price.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    meterKey: zMeter(),
    unitPriceCents: z.number().int().min(0).max(10_000_000),
    unitCostCents: z.number().int().min(0).max(10_000_000).default(0),
    perQuantity: z.number().int().min(1).max(1_000_000).default(1),
    note: z.string().trim().max(300).nullable().optional(),
  }),
  output: zUsagePrice,
  handler: async (ctx, input) => {
    // Database time, the same clock the spend guard compares against.
    const now = sql`now()` as unknown as Date;
    // Versioned: the current price is closed, never edited, so past usage keeps its price.
    const [previous] = await ctx.tx
      .update(usagePrices)
      .set({ effectiveUntil: now })
      .where(and(eq(usagePrices.meterKey, input.meterKey), isNull(usagePrices.countryCode), isNull(usagePrices.effectiveUntil), isNull(usagePrices.deletedAt)))
      .returning();
    const id = newId();
    const [row] = await ctx.tx
      .insert(usagePrices)
      .values({ id, meterKey: input.meterKey, unitPriceCents: input.unitPriceCents, unitCostCents: input.unitCostCents, perQuantity: input.perQuantity, effectiveFrom: now, note: input.note ?? null })
      .returning();
    const after = priceOut(row!);
    await ctx.audit({ action: 'platform.usage_price.set', targetType: 'usage_price', targetId: id, before: previous ? priceOut(previous) : null, after });
    return after;
  },
});

// ── Spend ledger and summary ──────────────────────────────────────────────────────
const zLedgerEntry = z.object({
  id: zId(),
  occurredAt: zIso(),
  organizationId: zId().nullable(),
  organizationName: z.string().nullable(),
  meterKey: z.string(),
  quantity: z.number().int(),
  amountCents: z.number().int(),
  costCents: z.number().int(),
  currency: z.string(),
  sourceType: z.string(),
  sourceId: z.string().nullable(),
});

export async function ledgerPage(
  tx: Tx,
  input: { limit?: number; cursor?: string; organizationId?: string | null; meterKey?: string },
) {
  const limit = pageLimit(input.limit);
  const cursor = readCursor(input.cursor, 2);
  const result = await tx.execute<{
    id: string;
    occurred_at: Date;
    organization_id: string | null;
    organization_name: string | null;
    meter_key: string;
    quantity: number;
    amount_cents: number;
    cost_cents: number;
    currency: string;
    source_type: string;
    source_id: string | null;
  }>(sql`
    select l.id, l.occurred_at, l.organization_id, o.name as organization_name, l.meter_key, l.quantity,
           l.amount_cents, l.cost_cents, l.currency, l.source_type, l.source_id
    from spend_ledger l left join organizations o on o.id = l.organization_id
    where true
      ${input.organizationId ? sql`and l.organization_id = ${input.organizationId}` : sql``}
      ${input.meterKey ? sql`and l.meter_key = ${input.meterKey}` : sql``}
      ${cursor ? sql`and (l.occurred_at, l.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
    order by l.occurred_at desc, l.id desc
    limit ${limit + 1}`);
  const page = result.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      occurredAt: iso(new Date(r.occurred_at)),
      organizationId: r.organization_id,
      organizationName: r.organization_name,
      meterKey: r.meter_key,
      quantity: Number(r.quantity),
      amountCents: Number(r.amount_cents),
      costCents: Number(r.cost_cents),
      currency: r.currency,
      sourceType: r.source_type,
      sourceId: r.source_id,
    })),
    nextCursor: result.rows.length > limit && last ? encodeCursor([iso(new Date(last.occurred_at)), last.id]) : null,
  };
}

export const listLedger = defineAction({
  ...platform,
  id: 'platform.spend.ledger',
  method: 'GET',
  path: '/founder/spend/ledger',
  summary: S('Livro de gastos', 'Spend ledger', 'Libro de gastos'),
  permission: 'platform.spend.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, organizationId: zId().optional(), meterKey: z.string().max(80).optional() }),
  output: pageOutput(zLedgerEntry),
  handler: async (ctx, input) => ledgerPage(ctx.tx, input),
});

const zCounter = z.object({ meterKey: z.string(), period: z.enum(['day', 'month']), amountCents: z.number().int(), costCents: z.number().int(), quantity: z.number().int() });

async function counters(tx: Tx, scopeKey: string) {
  const r = await tx.execute<{ meter_key: string; period: 'day' | 'month'; amount_cents: number; cost_cents: number; quantity: number }>(sql`
    select meter_key, period, amount_cents, cost_cents, quantity from spend_counters
    where scope_key = ${scopeKey}
      and ((period = 'day' and period_start = (now() at time zone ${SPEND_TIME_ZONE})::date)
        or (period = 'month' and period_start = date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date))`);
  return r.rows.map((c) => ({ meterKey: c.meter_key, period: c.period, amountCents: Number(c.amount_cents), costCents: Number(c.cost_cents), quantity: Number(c.quantity) }));
}

const zLimit = z.object({
  id: zId(),
  scopeType: z.enum(['platform', 'organization']),
  organizationId: zId().nullable(),
  meterKey: z.string(),
  period: z.enum(['day', 'month']),
  measure: z.enum(['cost', 'amount']),
  limitCents: z.number().int(),
  alertAtPct: z.number().int(),
  usedCents: z.number().int(),
  deleted: z.boolean(),
});

async function limitsWithUsage(tx: Tx, organizationId: string | null | { all: true }, includeDeleted = false) {
  const r = await tx.execute<{
    id: string; scope_type: 'platform' | 'organization'; organization_id: string | null; meter_key: string; period: 'day' | 'month';
    measure: 'cost' | 'amount'; limit_cents: number; alert_at_pct: number; used: number; deleted: boolean;
  }>(sql`
    select l.id, l.scope_type, l.organization_id, l.meter_key, l.period, l.measure, l.limit_cents, l.alert_at_pct,
           coalesce(case when l.measure = 'cost' then c.cost_cents else c.amount_cents end, 0)::bigint as used,
           (l.deleted_at is not null) as deleted
    from spend_limits l
    left join spend_counters c on c.scope_key = coalesce(l.organization_id::text, 'platform') and c.meter_key = l.meter_key
      and c.period = l.period
      and c.period_start = case when l.period = 'day' then (now() at time zone ${SPEND_TIME_ZONE})::date
                                else date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date end
    where ${includeDeleted ? sql`true` : sql`l.deleted_at is null`}
      ${organizationId !== null && typeof organizationId === 'object' ? sql`` : organizationId ? sql`and l.organization_id = ${organizationId}` : sql`and l.scope_type = 'platform'`}
    order by l.scope_type, l.meter_key, l.period`);
  return r.rows.map((l) => ({
    id: l.id,
    scopeType: l.scope_type,
    organizationId: l.organization_id,
    meterKey: l.meter_key,
    period: l.period,
    measure: l.measure,
    limitCents: Number(l.limit_cents),
    alertAtPct: l.alert_at_pct,
    usedCents: Number(l.used),
    deleted: l.deleted,
  }));
}

const zKillSwitch = z.object({ active: z.boolean(), reason: z.string().nullable(), activatedAt: zIso().nullable(), activatedBy: zId().nullable() });

async function killSwitchState(tx: Tx, organizationId: string | null) {
  const [row] = await tx
    .select()
    .from(spendKillSwitches)
    .where(
      and(
        organizationId ? eq(spendKillSwitches.organizationId, organizationId) : eq(spendKillSwitches.scopeType, 'platform'),
        isNull(spendKillSwitches.releasedAt),
        isNull(spendKillSwitches.deletedAt),
      ),
    );
  return { active: !!row, reason: row?.reason ?? null, activatedAt: isoOrNull(row?.activatedAt), activatedBy: row?.activatedBy ?? null };
}

export const spendSummary = defineAction({
  ...platform,
  id: 'platform.spend.summary',
  method: 'GET',
  path: '/founder/spend/summary',
  summary: S('Resumo de gastos e limites', 'Spending and limits summary', 'Resumen de gastos y límites'),
  permission: 'platform.spend.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    counters: z.array(zCounter),
    limits: z.array(zLimit),
    killSwitch: zKillSwitch,
    pausedOrganizations: z.array(z.object({ organizationId: zId(), organizationName: z.string(), reason: z.string(), activatedAt: zIso() })),
    topOrganizations: z.array(z.object({ organizationId: zId(), organizationName: z.string(), amountCents: z.number().int(), costCents: z.number().int() })),
  }),
  handler: async (ctx) => {
    const top = await ctx.tx.execute<{ organization_id: string; name: string; amount_cents: number; cost_cents: number }>(sql`
      select c.organization_id, o.name, c.amount_cents, c.cost_cents from spend_counters c
      join organizations o on o.id = c.organization_id
      where c.meter_key = '*' and c.period = 'month'
        and c.period_start = date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date
      order by c.cost_cents desc limit 10`);
    const paused = await ctx.tx.execute<{ organization_id: string; name: string; reason: string; activated_at: Date }>(sql`
      select k.organization_id, o.name, k.reason, k.activated_at from spend_kill_switches k
      join organizations o on o.id = k.organization_id
      where k.scope_type = 'organization' and k.released_at is null and k.deleted_at is null
      order by k.activated_at desc limit 100`);
    return {
      counters: await counters(ctx.tx, 'platform'),
      limits: await limitsWithUsage(ctx.tx, { all: true }, true),
      killSwitch: await killSwitchState(ctx.tx, null),
      pausedOrganizations: paused.rows.map((p) => ({ organizationId: p.organization_id, organizationName: p.name, reason: p.reason, activatedAt: iso(new Date(p.activated_at)) })),
      topOrganizations: top.rows.map((r) => ({ organizationId: r.organization_id, organizationName: r.name, amountCents: Number(r.amount_cents), costCents: Number(r.cost_cents) })),
    };
  },
});

export const setSpendLimit = defineAction({
  ...platform,
  id: 'platform.spend_limit.set',
  method: 'POST',
  path: '/founder/spend/limits',
  summary: S('Definir um limite de gastos', 'Set a spending limit', 'Definir un límite de gastos'),
  permission: 'platform.spend_limit.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    scopeType: z.enum(['platform', 'organization']),
    organizationId: zId().nullable().optional(),
    meterKey: z.union([z.literal('*'), zMeter()]).default('*'),
    period: z.enum(['day', 'month']),
    measure: z.enum(['cost', 'amount']).default('cost'),
    limitCents: z.number().int().min(0).max(10_000_000_000),
    alertAtPct: z.number().int().min(1).max(100).default(80),
  }),
  output: zLimit,
  handler: async (ctx, input) => {
    const orgId = input.scopeType === 'organization' ? (input.organizationId ?? null) : null;
    if (input.scopeType === 'organization' && !orgId) throw new AppError('validation_failed', { details: { fields: { organizationId: 'validation.required' } } });
    const now = ctx.services.now();
    const [previous] = await ctx.tx
      .update(spendLimits)
      .set({ deletedAt: now, deletionReason: 'replaced by a new limit' })
      .where(
        and(
          eq(spendLimits.scopeType, input.scopeType),
          orgId ? eq(spendLimits.organizationId, orgId) : isNull(spendLimits.organizationId),
          eq(spendLimits.meterKey, input.meterKey),
          eq(spendLimits.period, input.period),
          eq(spendLimits.measure, input.measure),
          isNull(spendLimits.deletedAt),
        ),
      )
      .returning();
    const id = newId();
    await ctx.tx.insert(spendLimits).values({ id, scopeType: input.scopeType, organizationId: orgId, meterKey: input.meterKey, period: input.period, measure: input.measure, limitCents: input.limitCents, alertAtPct: input.alertAtPct });
    const after = (await limitsWithUsage(ctx.tx, orgId)).find((l) => l.id === id)!;
    await ctx.audit({ action: 'platform.spend_limit.set', organizationId: orgId, targetType: 'spend_limit', targetId: id, before: previous ?? null, after });
    return after;
  },
});

export const deleteSpendLimit = defineAction({
  ...platform,
  id: 'platform.spend_limit.delete',
  method: 'POST',
  path: '/founder/spend/limits/{limitId}/delete',
  summary: S('Remover um limite de gastos (recuperável)', 'Remove a spending limit (restorable)', 'Eliminar un límite de gastos (recuperable)'),
  permission: 'platform.spend_limit.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ limitId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const r = await ctx.tx.update(spendLimits).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(and(eq(spendLimits.id, input.limitId), isNull(spendLimits.deletedAt))).returning();
    if (!r.length) throw new AppError('not_found');
    await ctx.audit({ action: 'platform.spend_limit.delete', organizationId: r[0]!.organizationId, targetType: 'spend_limit', targetId: input.limitId, reason: input.reason, before: r[0] });
    return OK;
  },
});

export const restoreSpendLimit = defineAction({
  ...platform,
  id: 'platform.spend_limit.restore',
  method: 'POST',
  path: '/founder/spend/limits/{limitId}/restore',
  summary: S('Restaurar um limite de gastos', 'Restore a spending limit', 'Restaurar un límite de gastos'),
  permission: 'platform.spend_limit.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ limitId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [l] = await ctx.tx.select().from(spendLimits).where(eq(spendLimits.id, input.limitId));
    if (!l?.deletedAt) throw new AppError('not_found');
    await ctx.tx.update(spendLimits).set({ deletedAt: null }).where(eq(spendLimits.id, l.id)).catch((e: unknown) => {
      throw new AppError('already_exists', { cause: e });
    });
    await ctx.audit({ action: 'platform.spend_limit.restore', organizationId: l.organizationId, targetType: 'spend_limit', targetId: l.id });
    return OK;
  },
});

async function switchKill(ctx: ActionContext, input: { scopeType: 'platform' | 'organization'; organizationId?: string | null; reason?: string }, activate: boolean) {
  const orgId = input.scopeType === 'organization' ? (input.organizationId ?? null) : null;
  if (input.scopeType === 'organization' && !orgId) throw new AppError('validation_failed', { details: { fields: { organizationId: 'validation.required' } } });
  const actor = requireActor(ctx);
  const now = ctx.services.now();
  const before = await killSwitchState(ctx.tx, orgId);
  if (activate) {
    if (before.active) return before;
    await ctx.tx.insert(spendKillSwitches).values({ id: newId(), scopeType: input.scopeType, organizationId: orgId, reason: input.reason ?? '', activatedBy: actor.userId, activatedAt: now });
  } else {
    await ctx.tx
      .update(spendKillSwitches)
      .set({ releasedAt: now, releasedBy: actor.userId })
      .where(and(orgId ? eq(spendKillSwitches.organizationId, orgId) : eq(spendKillSwitches.scopeType, 'platform'), isNull(spendKillSwitches.releasedAt), isNull(spendKillSwitches.deletedAt)));
  }
  const after = await killSwitchState(ctx.tx, orgId);
  await ctx.audit({ action: activate ? 'platform.kill_switch.activate' : 'platform.kill_switch.release', organizationId: orgId, targetType: 'kill_switch', targetId: orgId ?? 'platform', reason: input.reason ?? null, before, after });
  return after;
}

const zKillInput = z.object({ scopeType: z.enum(['platform', 'organization']), organizationId: zId().nullable().optional() });

export const activateKillSwitch = defineAction({
  ...platform,
  id: 'platform.kill_switch.activate',
  method: 'POST',
  path: '/founder/spend/kill-switch/activate',
  summary: S('Pausar todos os gastos (kill switch)', 'Pause all spending (kill switch)', 'Pausar todos los gastos (kill switch)'),
  permission: 'platform.kill_switch.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: zKillInput.extend({ reason: zReason() }),
  output: zKillSwitch,
  handler: async (ctx, input) => switchKill(ctx, input, true),
});

export const releaseKillSwitch = defineAction({
  ...platform,
  id: 'platform.kill_switch.release',
  method: 'POST',
  path: '/founder/spend/kill-switch/release',
  summary: S('Retomar os gastos', 'Resume spending', 'Reanudar los gastos'),
  permission: 'platform.kill_switch.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: zKillInput.extend({ reason: zReason().optional() }),
  output: zKillSwitch,
  handler: async (ctx, input) => switchKill(ctx, input, false),
});

// ── The organization's own usage view ─────────────────────────────────────────────
export const orgSpend = defineAction({
  id: 'spend.usage.get',
  method: 'GET',
  path: '/org/spend',
  summary: S('Consumo e gastos da organização', 'The organization’s usage and spending', 'Consumo y gastos de la organización'),
  tags: ['spend'],
  auth: 'session',
  tenant: 'organization',
  permission: 'spend.usage.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput }),
  output: z.object({ counters: z.array(zCounter), limits: z.array(zLimit), paused: z.boolean(), platformPaused: z.boolean(), ledger: pageOutput(zLedgerEntry) }),
  handler: async (ctx, input) => {
    const orgId = ctx.tenant.orgId as string;
    return {
      counters: await counters(ctx.tx, orgId),
      limits: await limitsWithUsage(ctx.tx, orgId),
      paused: (await killSwitchState(ctx.tx, orgId)).active,
      platformPaused: await ctx.services.spend.platformPaused(),
      ledger: await ledgerPage(ctx.tx, { ...input, organizationId: orgId }),
    };
  },
});

export const spendActions = [listUsagePrices, setUsagePrice, listLedger, spendSummary, setSpendLimit, deleteSpendLimit, restoreSpendLimit, activateKillSwitch, releaseKillSwitch, orgSpend];
