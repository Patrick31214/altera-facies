import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  agendaRooms,
  clinics,
  financeCostRates,
  financeProcedurePricing,
  financeSettings,
  memberships,
  newId,
  procedures,
  users,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { zCurrency } from '../../countries/catalog';
import { AppError } from '../../errors';
import { OK, okOutput, requireActor, S, zId, zReason } from '../shared';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  orgScope,
  TAGS,
  viewOf,
  viewScope,
  zAllUnits,
  zDate,
} from './context';
import { FINANCE_PERMISSIONS as PERM } from './permissions';

/**
 * Finance settings: the organization's targets and rules, hourly time costs per unit (effective
 * from a date, so past margins keep the rates of their time) and each procedure's market band and
 * target margin. Every change is audited with before/after; nothing is hard-deleted.
 */

const zSettings = z.object({
  targetMarginBp: z.number().int(),
  pricingLookbackDays: z.number().int(),
  priceRoundingMinor: z.number().int().nullable(),
  cardSettlement: z.enum(['upfront', 'per_installment']),
  marginDropAlertBp: z.number().int(),
  overdueAlertDays: z.number().int(),
  currency: z.string(),
});

export const getSettings = defineAction({
  id: 'finance.settings.get',
  method: 'GET',
  path: '/finance/settings',
  summary: S('Configurações financeiras', 'Finance settings', 'Configuración financiera'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ allUnits: zAllUnits }),
  output: zSettings,
  handler: async (ctx) => {
    const { id: _id, ...s } = await loadSettings(ctx.tx, ctx.tenant.orgId as string);
    return s;
  },
});

export const updateSettings = defineAction({
  id: 'finance.settings.update',
  method: 'PATCH',
  path: '/finance/settings',
  summary: S(
    'Alterar configurações financeiras',
    'Change finance settings',
    'Cambiar la configuración financiera',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    targetMarginBp: z.number().int().min(0).max(9500).optional(),
    pricingLookbackDays: z.number().int().min(14).max(730).optional(),
    priceRoundingMinor: z.number().int().min(1).max(100_000_000).nullable().optional(),
    cardSettlement: z.enum(['upfront', 'per_installment']).optional(),
    marginDropAlertBp: z.number().int().min(100).max(10_000).optional(),
    overdueAlertDays: z.number().int().min(1).max(365).optional(),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = ctx.tenant.orgId as string;
    const before = await loadSettings(ctx.tx, orgId);
    const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    if (before.id) {
      await ctx.tx.update(financeSettings).set(set).where(eq(financeSettings.id, before.id));
    } else {
      await ctx.tx
        .insert(financeSettings)
        .values({ id: newId(), organizationId: orgId, ...DEFAULT_SETTINGS, ...set, createdBy: actor.userId });
    }
    const { id: _a, ...after } = await loadSettings(ctx.tx, orgId);
    const changed = Object.keys(set) as (keyof typeof after)[];
    await ctx.audit({
      action: 'finance.settings.update',
      targetType: 'finance_settings',
      targetId: orgId,
      before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, after[k]])),
    });
    return after;
  },
});

// ── Hourly cost rates ──────────────────────────────────────────────────────────────────

const zRate = z.object({
  id: zId(),
  clinicId: zId(),
  clinicName: z.string(),
  kind: z.enum(['professional', 'room']),
  subjectId: zId().nullable(),
  subjectName: z.string().nullable(),
  hourlyCostCents: z.number().int(),
  currency: z.string(),
  effectiveFrom: z.string(),
  notes: z.string().nullable(),
  archived: z.boolean(),
  deletionReason: z.string().nullable(),
});

type RateRow = typeof financeCostRates.$inferSelect;

async function ratesOut(ctx: ActionContext, rows: RateRow[]) {
  const orgId = ctx.tenant.orgId as string;
  const userIds = rows
    .filter((r) => r.kind === 'professional' && r.subjectId)
    .map((r) => r.subjectId as string);
  const roomIds = rows.filter((r) => r.kind === 'room' && r.subjectId).map((r) => r.subjectId as string);
  const [cl, us, rm] = [
    await ctx.tx
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.organizationId, orgId)),
    userIds.length
      ? await ctx.tx
          .select({ id: users.id, name: users.displayName })
          .from(users)
          .where(
            sql`${users.id} in (${sql.join(
              userIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
      : [],
    roomIds.length
      ? await ctx.tx
          .select({ id: agendaRooms.id, name: agendaRooms.name })
          .from(agendaRooms)
          .where(
            sql`${agendaRooms.id} in (${sql.join(
              roomIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
      : [],
  ];
  const names = new Map([...cl, ...us, ...rm].map((x) => [x.id, x.name]));
  return rows.map((r) => ({
    id: r.id,
    clinicId: r.clinicId,
    clinicName: names.get(r.clinicId) ?? '',
    kind: r.kind,
    subjectId: r.subjectId,
    subjectName: r.subjectId ? (names.get(r.subjectId) ?? null) : null,
    hourlyCostCents: r.hourlyCostCents,
    currency: r.currency,
    effectiveFrom: r.effectiveFrom,
    notes: r.notes,
    archived: r.deletedAt !== null,
    deletionReason: r.deletionReason,
  }));
}

function requireOnClinic(ctx: ActionContext, key: string, clinicId: string) {
  if (!ctx.perms?.can(key, { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId }))
    throw new AppError('permission_denied', { details: { permission: key } });
}

export const listRates = defineAction({
  id: 'finance.rates.list',
  method: 'GET',
  path: '/finance/rates',
  summary: S(
    'Custos por hora de profissionais e salas',
    'Hourly costs of professionals and rooms',
    'Costos por hora de profesionales y salas',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ allUnits: zAllUnits, archived: z.enum(['true', 'false']).optional() }),
  /** `currency` is the organization's (the default for a new hourly cost). */
  output: z.object({ items: z.array(zRate), currency: z.string() }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const rows = await ctx.tx
      .select()
      .from(financeCostRates)
      .where(
        and(
          eq(financeCostRates.organizationId, view.orgId),
          view.clinicId ? eq(financeCostRates.clinicId, view.clinicId) : undefined,
          input.archived === 'true'
            ? sql`${financeCostRates.deletedAt} is not null`
            : isNull(financeCostRates.deletedAt),
        ),
      )
      .orderBy(
        asc(financeCostRates.clinicId),
        asc(financeCostRates.kind),
        asc(financeCostRates.subjectId),
        desc(financeCostRates.effectiveFrom),
      )
      .limit(1000);
    return { items: await ratesOut(ctx, rows), currency: (await loadSettings(ctx.tx, view.orgId)).currency };
  },
});

async function assertSubject(
  ctx: ActionContext,
  clinicId: string,
  kind: 'professional' | 'room',
  subjectId: string | null,
) {
  const orgId = ctx.tenant.orgId as string;
  const [c] = await ctx.tx
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, orgId), isNull(clinics.deletedAt)));
  if (!c) throw new AppError('validation_failed', { details: { fields: { clinicId: 'not_found' } } });
  if (!subjectId) return;
  const found =
    kind === 'professional'
      ? await ctx.tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.organizationId, orgId),
              eq(memberships.userId, subjectId),
              isNull(memberships.deletedAt),
            ),
          )
      : await ctx.tx
          .select({ id: agendaRooms.id })
          .from(agendaRooms)
          .where(
            and(
              eq(agendaRooms.id, subjectId),
              eq(agendaRooms.clinicId, clinicId),
              isNull(agendaRooms.deletedAt),
            ),
          );
  if (!found.length)
    throw new AppError('validation_failed', { details: { fields: { subjectId: 'not_found' } } });
}

const conflictOn = (error: unknown) =>
  (error as { cause?: { code?: string } }).cause?.code === '23505' ||
  (error as { code?: string }).code === '23505';

export const createRate = defineAction({
  id: 'finance.rates.create',
  method: 'POST',
  path: '/finance/rates',
  summary: S('Definir custo por hora', 'Set an hourly cost', 'Definir costo por hora'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    clinicId: zId().optional(),
    kind: z.enum(['professional', 'room']),
    subjectId: zId().nullable().optional(),
    hourlyCostCents: z.number().int().min(0).max(100_000_000),
    currency: zCurrency(),
    effectiveFrom: zDate(),
    notes: z.string().trim().max(500).nullable().optional(),
    allUnits: zAllUnits,
  }),
  output: zRate,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = input.clinicId ?? ctx.tenant.clinicId;
    if (!clinicId)
      throw new AppError('validation_failed', { details: { fields: { clinicId: 'validation.required' } } });
    requireOnClinic(ctx, PERM.SETTINGS_MANAGE, clinicId);
    await assertSubject(ctx, clinicId, input.kind, input.subjectId ?? null);
    const id = newId();
    try {
      await ctx.tx.execute(sql`savepoint finance_rate`);
      await ctx.tx
        .insert(financeCostRates)
        .values({
          id,
          organizationId: ctx.tenant.orgId as string,
          clinicId,
          kind: input.kind,
          subjectId: input.subjectId ?? null,
          hourlyCostCents: input.hourlyCostCents,
          currency: input.currency,
          effectiveFrom: input.effectiveFrom,
          notes: input.notes || null,
          createdBy: actor.userId,
        });
      await ctx.tx.execute(sql`release savepoint finance_rate`);
    } catch (error) {
      if (!conflictOn(error)) throw error;
      await ctx.tx.execute(sql`rollback to savepoint finance_rate`);
      throw new AppError('already_exists', {
        details: { resource: 'finance_rate', effectiveFrom: input.effectiveFrom },
      });
    }
    const [row] = await ctx.tx.select().from(financeCostRates).where(eq(financeCostRates.id, id));
    await ctx.audit({
      action: 'finance.rates.create',
      targetType: 'finance_cost_rate',
      targetId: id,
      after: {
        clinicId,
        kind: input.kind,
        subjectId: input.subjectId ?? null,
        hourlyCostCents: input.hourlyCostCents,
        currency: input.currency,
        effectiveFrom: input.effectiveFrom,
      },
    });
    return (await ratesOut(ctx, [row!]))[0]!;
  },
});

async function loadRate(ctx: ActionContext, id: string) {
  const [r] = await ctx.tx
    .select()
    .from(financeCostRates)
    .where(and(eq(financeCostRates.id, id), eq(financeCostRates.organizationId, ctx.tenant.orgId as string)))
    .for('update');
  if (!r) throw new AppError('not_found', { details: { resource: 'finance_rate' } });
  requireOnClinic(ctx, PERM.SETTINGS_MANAGE, r.clinicId);
  return r;
}

export const updateRate = defineAction({
  id: 'finance.rates.update',
  method: 'PATCH',
  path: '/finance/rates/{rateId}',
  summary: S('Corrigir um custo por hora', 'Correct an hourly cost', 'Corregir un costo por hora'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    rateId: zId(),
    hourlyCostCents: z.number().int().min(0).max(100_000_000).optional(),
    currency: zCurrency().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    allUnits: zAllUnits,
  }),
  output: zRate,
  handler: async (ctx, input) => {
    const r = await loadRate(ctx, input.rateId);
    if (r.deletedAt) throw new AppError('invalid_state', { details: { archived: true } });
    const set: Partial<typeof financeCostRates.$inferInsert> = {};
    if (input.hourlyCostCents !== undefined) set.hourlyCostCents = input.hourlyCostCents;
    if (input.currency !== undefined) set.currency = input.currency;
    if (input.notes !== undefined) set.notes = input.notes || null;
    if (!Object.keys(set).length) return (await ratesOut(ctx, [r]))[0]!;
    const [after] = await ctx.tx
      .update(financeCostRates)
      .set(set)
      .where(eq(financeCostRates.id, r.id))
      .returning();
    await ctx.audit({
      action: 'finance.rates.update',
      targetType: 'finance_cost_rate',
      targetId: r.id,
      before: { hourlyCostCents: r.hourlyCostCents, currency: r.currency, notes: r.notes },
      after: { hourlyCostCents: after!.hourlyCostCents, currency: after!.currency, notes: after!.notes },
    });
    return (await ratesOut(ctx, [after!]))[0]!;
  },
});

export const archiveRate = defineAction({
  id: 'finance.rates.archive',
  method: 'POST',
  path: '/finance/rates/{rateId}/archive',
  summary: S('Arquivar um custo por hora', 'Archive an hourly cost', 'Archivar un costo por hora'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ rateId: zId(), reason: zReason(), allUnits: zAllUnits }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadRate(ctx, input.rateId);
    if (r.deletedAt) return OK;
    await ctx.tx
      .update(financeCostRates)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(financeCostRates.id, r.id));
    await ctx.audit({
      action: 'finance.rates.archive',
      targetType: 'finance_cost_rate',
      targetId: r.id,
      reason: input.reason,
      before: { hourlyCostCents: r.hourlyCostCents, currency: r.currency, effectiveFrom: r.effectiveFrom },
    });
    return OK;
  },
});

export const restoreRate = defineAction({
  id: 'finance.rates.restore',
  method: 'POST',
  path: '/finance/rates/{rateId}/restore',
  summary: S('Restaurar um custo por hora', 'Restore an hourly cost', 'Restaurar un costo por hora'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ rateId: zId(), allUnits: zAllUnits }),
  output: zRate,
  handler: async (ctx, input) => {
    const r = await loadRate(ctx, input.rateId);
    if (!r.deletedAt) return (await ratesOut(ctx, [r]))[0]!;
    const [dup] = await ctx.tx
      .select({ id: financeCostRates.id })
      .from(financeCostRates)
      .where(
        and(
          eq(financeCostRates.clinicId, r.clinicId),
          eq(financeCostRates.kind, r.kind),
          r.subjectId ? eq(financeCostRates.subjectId, r.subjectId) : isNull(financeCostRates.subjectId),
          eq(financeCostRates.effectiveFrom, r.effectiveFrom),
          isNull(financeCostRates.deletedAt),
        ),
      );
    if (dup) throw new AppError('already_exists', { details: { resource: 'finance_rate', rateId: dup.id } });
    const [after] = await ctx.tx
      .update(financeCostRates)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(financeCostRates.id, r.id))
      .returning();
    await ctx.audit({
      action: 'finance.rates.restore',
      targetType: 'finance_cost_rate',
      targetId: r.id,
      before: { archived: true },
      after: { archived: false },
    });
    return (await ratesOut(ctx, [after!]))[0]!;
  },
});

// ── Procedure market band and target margin ────────────────────────────────────────────

export const zBand = z.object({
  id: zId(),
  procedureId: zId(),
  targetMarginBp: z.number().int().nullable(),
  market: z
    .object({ minCents: z.number().int(), maxCents: z.number().int(), currency: z.string() })
    .nullable(),
  notes: z.string().nullable(),
});
export const bandOut = (b: typeof financeProcedurePricing.$inferSelect): z.input<typeof zBand> => ({
  id: b.id,
  procedureId: b.procedureId,
  targetMarginBp: b.targetMarginBp,
  market:
    b.marketMinCents !== null && b.marketMaxCents !== null && b.currency
      ? { minCents: b.marketMinCents, maxCents: b.marketMaxCents, currency: b.currency }
      : null,
  notes: b.notes,
});

export const setBand = defineAction({
  id: 'finance.pricing.band_set',
  method: 'PUT',
  path: '/finance/pricing/procedures/{procedureId}/band',
  summary: S(
    'Definir faixa de mercado e margem-alvo de um procedimento',
    'Set a procedure’s market band and target margin',
    'Definir rango de mercado y margen objetivo de un procedimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: z
    .object({
      procedureId: zId(),
      targetMarginBp: z.number().int().min(0).max(9500).nullable(),
      market: z
        .object({
          minCents: z.number().int().min(0).max(100_000_000),
          maxCents: z.number().int().min(0).max(100_000_000),
          currency: zCurrency(),
        })
        .nullable(),
      notes: z.string().trim().max(500).nullable().optional(),
    })
    .superRefine((v, issue) => {
      if (v.market && v.market.minCents > v.market.maxCents)
        issue.addIssue({ code: 'custom', path: ['market', 'maxCents'], message: 'must_be_at_least_min' });
    }),
  output: zBand,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = ctx.tenant.orgId as string;
    const [p] = await ctx.tx
      .select()
      .from(procedures)
      .where(
        and(
          eq(procedures.id, input.procedureId),
          eq(procedures.organizationId, orgId),
          isNull(procedures.deletedAt),
        ),
      );
    if (!p) throw new AppError('not_found', { details: { resource: 'procedure' } });
    if (input.market && p.currency && input.market.currency !== p.currency)
      throw new AppError('currency_mismatch', {
        details: { expected: p.currency, got: input.market.currency },
      });
    const values = {
      targetMarginBp: input.targetMarginBp,
      marketMinCents: input.market?.minCents ?? null,
      marketMaxCents: input.market?.maxCents ?? null,
      currency: input.market?.currency ?? null,
      notes: input.notes || null,
    };
    const [existing] = await ctx.tx
      .select()
      .from(financeProcedurePricing)
      .where(and(eq(financeProcedurePricing.procedureId, p.id), isNull(financeProcedurePricing.deletedAt)))
      .for('update');
    const [row] = existing
      ? await ctx.tx
          .update(financeProcedurePricing)
          .set(values)
          .where(eq(financeProcedurePricing.id, existing.id))
          .returning()
      : await ctx.tx
          .insert(financeProcedurePricing)
          .values({
            id: newId(),
            organizationId: orgId,
            procedureId: p.id,
            ...values,
            createdBy: actor.userId,
          })
          .returning();
    await ctx.audit({
      action: 'finance.pricing.band_set',
      targetType: 'procedure',
      targetId: p.id,
      before: existing ? bandOut(existing) : null,
      after: bandOut(row!),
    });
    return bandOut(row!);
  },
});

async function loadBand(ctx: ActionContext, procedureId: string, archived: boolean) {
  const [b] = await ctx.tx
    .select()
    .from(financeProcedurePricing)
    .where(
      and(
        eq(financeProcedurePricing.procedureId, procedureId),
        eq(financeProcedurePricing.organizationId, ctx.tenant.orgId as string),
        archived
          ? sql`${financeProcedurePricing.deletedAt} is not null`
          : isNull(financeProcedurePricing.deletedAt),
      ),
    )
    .orderBy(desc(financeProcedurePricing.deletedAt))
    .limit(1)
    .for('update');
  return b ?? null;
}

export const archiveBand = defineAction({
  id: 'finance.pricing.band_archive',
  method: 'POST',
  path: '/finance/pricing/procedures/{procedureId}/band/archive',
  summary: S(
    'Arquivar a faixa de mercado de um procedimento',
    'Archive a procedure’s market band',
    'Archivar el rango de mercado de un procedimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ procedureId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const b = await loadBand(ctx, input.procedureId, false);
    if (!b) throw new AppError('not_found', { details: { resource: 'procedure_band' } });
    await ctx.tx
      .update(financeProcedurePricing)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(financeProcedurePricing.id, b.id));
    await ctx.audit({
      action: 'finance.pricing.band_archive',
      targetType: 'procedure',
      targetId: input.procedureId,
      reason: input.reason,
      before: bandOut(b),
    });
    return OK;
  },
});

export const restoreBand = defineAction({
  id: 'finance.pricing.band_restore',
  method: 'POST',
  path: '/finance/pricing/procedures/{procedureId}/band/restore',
  summary: S(
    'Restaurar a última faixa de mercado arquivada',
    'Restore the last archived market band',
    'Restaurar el último rango de mercado archivado',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.SETTINGS_MANAGE,
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ procedureId: zId() }),
  output: zBand,
  handler: async (ctx, input) => {
    if (await loadBand(ctx, input.procedureId, false))
      throw new AppError('already_exists', { details: { resource: 'procedure_band' } });
    const b = await loadBand(ctx, input.procedureId, true);
    if (!b) throw new AppError('not_found', { details: { resource: 'procedure_band' } });
    const [row] = await ctx.tx
      .update(financeProcedurePricing)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(financeProcedurePricing.id, b.id))
      .returning();
    await ctx.audit({
      action: 'finance.pricing.band_restore',
      targetType: 'procedure',
      targetId: input.procedureId,
      after: bandOut(row!),
    });
    return bandOut(row!);
  },
});

export const settingsActions = [
  getSettings,
  updateSettings,
  listRates,
  createRate,
  updateRate,
  archiveRate,
  restoreRate,
  setBand,
  archiveBand,
  restoreBand,
];
