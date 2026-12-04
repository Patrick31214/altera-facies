import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, financeReceivableResolutions, newId, paymentCharges } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { OK, okOutput, pageLimit, readCursor, requireActor, S, zId, zPageInput, zReason } from '../shared';
import { ageing, ageingRange, AGEING_BUCKETS, addDays, type AgeingBucket } from './calc';
import { TAGS, viewOf, viewScope, zAllUnits, zDate, type View } from './context';
import { dueDate, loadAgeing, loadCardScheduled, openReceivable } from './ledger';
import { loadSettings } from './context';
import { FINANCE_PERMISSIONS as PERM } from './permissions';

/**
 * Receivables: what patients still owe the clinic (open or expired charges nobody resolved), with
 * ageing by due date, and the clinic's resolutions of a receivable outside the payments layer
 * (paid in cash or directly, written off, or not owed). A resolution is archived to reopen it.
 */

const zResolution = z.object({
  id: zId(),
  kind: z.enum(['paid_outside', 'uncollectible', 'not_owed']),
  method: z.enum(['cash', 'pix', 'bank_transfer', 'card_machine', 'other']).nullable(),
  settledOn: z.string(),
  reason: z.string(),
  archived: z.boolean(),
});

export const zReceivable = z.object({
  chargeId: zId(),
  description: z.string(),
  payerName: z.string().nullable(),
  patientId: zId().nullable(),
  clinicId: zId().nullable(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.string(),
  dueOn: z.string(),
  daysOverdue: z.number().int(),
  bucket: z.enum(['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus']),
  createdAt: z.string(),
  /** The charge's page (law 13). */
  href: z.string(),
  resolution: zResolution.nullable(),
});

interface Row extends Record<string, unknown> {
  id: string;
  description: string;
  payer_name: string | null;
  payer_party_type: string | null;
  payer_party_id: string | null;
  clinic_id: string | null;
  amount_cents: number;
  currency: string;
  status: string;
  due_on: string;
  expires_at: string;
  created_at: string;
  w_id: string | null;
  w_kind: 'paid_outside' | 'uncollectible' | 'not_owed' | null;
  w_method: 'cash' | 'pix' | 'bank_transfer' | 'card_machine' | 'other' | null;
  w_settled_on: string | null;
  w_reason: string | null;
}

const receivableOut = (r: Row, today: string): z.input<typeof zReceivable> => {
  const a = ageing(r.due_on, today);
  return {
    chargeId: r.id,
    description: r.description,
    payerName: r.payer_name,
    patientId: r.payer_party_type === 'patient' ? r.payer_party_id : null,
    clinicId: r.clinic_id,
    amountCents: Number(r.amount_cents),
    currency: r.currency,
    status: r.status,
    dueOn: r.due_on,
    daysOverdue: r.w_id ? 0 : a.daysOverdue,
    bucket: r.w_id ? 'current' : a.bucket,
    createdAt: new Date(r.created_at).toISOString(),
    href: `/financeiro/recebimentos/cobrancas/${r.id}`,
    resolution: r.w_id
      ? {
          id: r.w_id,
          kind: r.w_kind!,
          method: r.w_method,
          settledOn: r.w_settled_on!,
          reason: r.w_reason!,
          archived: false,
        }
      : null,
  };
};

const unitOf = (v: View) => (v.clinicId ? sql`and c.clinic_id = ${v.clinicId}::uuid` : sql``);

export const listReceivables = defineAction({
  id: 'finance.receivables.list',
  method: 'GET',
  path: '/finance/receivables',
  summary: S(
    'Contas a receber com atraso por faixa',
    'Receivables with ageing',
    'Cuentas por cobrar con antigüedad',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.RECEIVABLE_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    allUnits: zAllUnits,
    state: z.enum(['open', 'resolved']).default('open'),
    bucket: z.enum(AGEING_BUCKETS as [AgeingBucket, ...AgeingBucket[]]).optional(),
    /** Only receivables overdue by more than this many days. */
    overdueDays: z.coerce.number().int().min(0).max(3650).optional(),
    patientId: zId().optional(),
  }),
  output: z.object({
    items: z.array(zReceivable),
    nextCursor: z.string().nullable(),
    today: z.string(),
    ageing: z.array(
      z.object({
        currency: z.string(),
        current: z.number().int(),
        d1_30: z.number().int(),
        d31_60: z.number().int(),
        d61_90: z.number().int(),
        d90_plus: z.number().int(),
        count: z.number().int(),
        overdueCount: z.number().int(),
      }),
    ),
    cardScheduled: z.array(z.object({ currency: z.string(), cents: z.number().int() })),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const limit = pageLimit(input.limit);
    const tz = view.timeZone;
    const patient = input.patientId
      ? sql`and c.payer_party_type = 'patient' and c.payer_party_id = ${input.patientId}::uuid`
      : sql``;
    const select = sql`select c.id, c.description, c.payer_name, c.payer_party_type, c.payer_party_id, c.clinic_id, c.amount_cents, c.currency, c.status,
        ${dueDate(tz)}::text as due_on, c.expires_at, c.created_at`;
    let rows: Row[];
    if (input.state === 'open') {
      const cursor = readCursor(input.cursor, 2);
      const range = input.bucket ? ageingRange(input.bucket, view.today) : { from: null, to: null };
      const late = input.overdueDays !== undefined ? addDays(view.today, -(input.overdueDays + 1)) : null;
      const r = await ctx.tx.execute<Row>(sql`
        ${select}, null as w_id, null as w_kind, null as w_method, null as w_settled_on, null as w_reason
        from payment_charges c
        where ${openReceivable(view.orgId)} ${unitOf(view)} ${patient}
          ${range.from ? sql`and ${dueDate(tz)} >= ${range.from}::date` : sql``}
          ${range.to ? sql`and ${dueDate(tz)} <= ${range.to}::date` : sql``}
          ${late ? sql`and ${dueDate(tz)} <= ${late}::date` : sql``}
          ${cursor ? sql`and (c.expires_at, c.id) > (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
        order by c.expires_at, c.id limit ${limit + 1}`);
      rows = r.rows;
    } else {
      const cursor = readCursor(input.cursor, 2);
      const r = await ctx.tx.execute<Row>(sql`
        ${select}, w.id as w_id, w.kind as w_kind, w.method as w_method, w.settled_on::text as w_settled_on, w.reason as w_reason
        from finance_receivable_resolutions w join payment_charges c on c.id = w.charge_id
        where w.organization_id = ${view.orgId} and w.deleted_at is null and c.deleted_at is null ${unitOf(view)} ${patient}
          ${cursor ? sql`and (w.settled_on, w.id) < (${cursor[0]}::date, ${cursor[1]}::uuid)` : sql``}
        order by w.settled_on desc, w.id desc limit ${limit + 1}`);
      rows = r.rows;
    }
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor(
            input.state === 'open'
              ? [new Date(last.expires_at).toISOString(), last.id]
              : [last.w_settled_on, last.w_id],
          )
        : null;
    const settings = await loadSettings(ctx.tx, view.orgId);
    const s = { orgId: view.orgId, clinicId: view.clinicId, timeZone: tz };
    return {
      items: page.map((r) => receivableOut(r, view.today)),
      nextCursor,
      today: view.today,
      ageing: await loadAgeing(ctx.tx, s, view.today, input.patientId ?? null),
      cardScheduled:
        settings.cardSettlement === 'per_installment' && !input.patientId
          ? await loadCardScheduled(ctx.tx, s, view.today)
          : [],
    };
  },
});

async function lockCharge(ctx: ActionContext, chargeId: string) {
  const orgId = ctx.tenant.orgId as string;
  const [c] = await ctx.tx
    .select()
    .from(paymentCharges)
    .where(
      and(
        eq(paymentCharges.id, chargeId),
        eq(paymentCharges.organizationId, orgId),
        eq(paymentCharges.purpose, 'patient'),
        isNull(paymentCharges.deletedAt),
      ),
    )
    .for('update');
  if (!c) throw new AppError('not_found', { details: { resource: 'charge' } });
  // A person holding the key over one unit acts only on that unit's charges.
  if (
    !ctx.perms?.can(
      PERM.RECEIVABLE_RESOLVE,
      c.clinicId ? { kind: 'clinic', orgId, clinicId: c.clinicId } : { kind: 'organization', orgId },
    )
  ) {
    throw new AppError('permission_denied', { details: { permission: PERM.RECEIVABLE_RESOLVE } });
  }
  return c;
}

const OPEN = new Set(['pending', 'processing', 'requires_action', 'failed', 'expired']);

export const resolveReceivable = defineAction({
  id: 'finance.receivables.resolve',
  method: 'POST',
  path: '/finance/receivables/{chargeId}/resolve',
  summary: S(
    'Dar baixa em um recebível (recebido por fora, perda ou não devido)',
    'Settle a receivable (paid outside, written off or not owed)',
    'Dar de baja una cuenta por cobrar (cobrada por fuera, pérdida o no adeudada)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.RECEIVABLE_RESOLVE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z
    .object({
      chargeId: zId(),
      kind: z.enum(['paid_outside', 'uncollectible', 'not_owed']),
      method: z.enum(['cash', 'pix', 'bank_transfer', 'card_machine', 'other']).optional(),
      settledOn: zDate(),
      reason: zReason(),
      allUnits: zAllUnits,
    })
    .superRefine((v, issue) => {
      if ((v.kind === 'paid_outside') !== !!v.method)
        issue.addIssue({
          code: 'custom',
          path: ['method'],
          message: v.method ? 'validation.invalid' : 'validation.required',
        });
    }),
  output: zResolution,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const view = await viewOf(ctx, 'true');
    if (input.settledOn > view.today)
      throw new AppError('validation_failed', { details: { fields: { settledOn: 'not_in_future' } } });
    const c = await lockCharge(ctx, input.chargeId);
    if (!OPEN.has(c.status)) throw new AppError('invalid_state', { details: { status: c.status } });
    const [existing] = await ctx.tx
      .select({ id: financeReceivableResolutions.id })
      .from(financeReceivableResolutions)
      .where(
        and(eq(financeReceivableResolutions.chargeId, c.id), isNull(financeReceivableResolutions.deletedAt)),
      );
    if (existing)
      throw new AppError('already_exists', {
        details: { resource: 'receivable_resolution', resolutionId: existing.id },
      });
    const id = newId();
    const [row] = await ctx.tx
      .insert(financeReceivableResolutions)
      .values({
        id,
        organizationId: c.organizationId,
        chargeId: c.id,
        kind: input.kind,
        method: input.method ?? null,
        settledOn: input.settledOn,
        amountCents: c.amountCents,
        currency: c.currency,
        reason: input.reason,
        createdBy: actor.userId,
      })
      .returning();
    await ctx.audit({
      action: 'finance.receivables.resolve',
      targetType: 'payment_charge',
      targetId: c.id,
      reason: input.reason,
      before: { status: c.status, receivable: true },
      after: {
        resolutionId: id,
        kind: input.kind,
        method: input.method ?? null,
        settledOn: input.settledOn,
        amountCents: c.amountCents,
        currency: c.currency,
      },
    });
    return {
      id,
      kind: row!.kind,
      method: row!.method,
      settledOn: row!.settledOn,
      reason: row!.reason,
      archived: false,
    };
  },
});

async function loadResolution(ctx: ActionContext, id: string) {
  const [w] = await ctx.tx
    .select()
    .from(financeReceivableResolutions)
    .where(
      and(
        eq(financeReceivableResolutions.id, id),
        eq(financeReceivableResolutions.organizationId, ctx.tenant.orgId as string),
      ),
    )
    .for('update');
  if (!w) throw new AppError('not_found', { details: { resource: 'receivable_resolution' } });
  return w;
}

export const reopenReceivable = defineAction({
  id: 'finance.receivables.reopen',
  method: 'POST',
  path: '/finance/receivables/resolutions/{resolutionId}/archive',
  summary: S(
    'Desfazer a baixa de um recebível (volta a ficar em aberto)',
    'Undo a receivable settlement (it is open again)',
    'Deshacer la baja de una cuenta por cobrar (vuelve a quedar abierta)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.RECEIVABLE_RESOLVE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ resolutionId: zId(), reason: zReason(), allUnits: zAllUnits }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const w = await loadResolution(ctx, input.resolutionId);
    await lockCharge(ctx, w.chargeId);
    if (w.deletedAt) return OK;
    await ctx.tx
      .update(financeReceivableResolutions)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(financeReceivableResolutions.id, w.id));
    await ctx.audit({
      action: 'finance.receivables.reopen',
      targetType: 'payment_charge',
      targetId: w.chargeId,
      reason: input.reason,
      before: { resolutionId: w.id, kind: w.kind, settledOn: w.settledOn },
      after: { receivable: true },
    });
    return OK;
  },
});

export const restoreResolution = defineAction({
  id: 'finance.receivables.restore_resolution',
  method: 'POST',
  path: '/finance/receivables/resolutions/{resolutionId}/restore',
  summary: S(
    'Restaurar a baixa desfeita de um recebível',
    'Restore an undone receivable settlement',
    'Restaurar la baja deshecha de una cuenta por cobrar',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.RECEIVABLE_RESOLVE,
  scope: viewScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ resolutionId: zId(), allUnits: zAllUnits }),
  output: okOutput,
  handler: async (ctx, input) => {
    const w = await loadResolution(ctx, input.resolutionId);
    const c = await lockCharge(ctx, w.chargeId);
    if (!w.deletedAt) return OK;
    if (!OPEN.has(c.status)) throw new AppError('invalid_state', { details: { status: c.status } });
    const [other] = await ctx.tx
      .select({ id: financeReceivableResolutions.id })
      .from(financeReceivableResolutions)
      .where(
        and(eq(financeReceivableResolutions.chargeId, c.id), isNull(financeReceivableResolutions.deletedAt)),
      );
    if (other)
      throw new AppError('already_exists', {
        details: { resource: 'receivable_resolution', resolutionId: other.id },
      });
    await ctx.tx
      .update(financeReceivableResolutions)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(financeReceivableResolutions.id, w.id));
    await ctx.audit({
      action: 'finance.receivables.restore_resolution',
      targetType: 'payment_charge',
      targetId: c.id,
      before: { receivable: true },
      after: { resolutionId: w.id, kind: w.kind, settledOn: w.settledOn },
    });
    return OK;
  },
});

export const receivableActions = [listReceivables, resolveReceivable, reopenReceivable, restoreResolution];
