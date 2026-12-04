import { and, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, encodeCursor, financeExpenses, newId } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { zCurrency } from '../../countries/catalog';
import { AppError } from '../../errors';
import { OK, okOutput, pageLimit, readCursor, requireActor, S, zId, zPageInput, zReason } from '../shared';
import { loadSettings, TAGS, viewOf, viewScope, zAllUnits, zDate } from './context';
import { FINANCE_PERMISSIONS as PERM } from './permissions';

/**
 * Manual expenses (rent, payroll, supplies…): recorded per unit or for the whole organization,
 * paid when they get a payment date. Edits keep before/after in the audit; archiving is a soft
 * delete with a reason and every archived expense can be restored.
 */

export const EXPENSE_CATEGORIES = [
  'rent',
  'payroll',
  'professional_fees',
  'supplies',
  'equipment',
  'marketing',
  'software',
  'utilities',
  'taxes',
  'financial',
  'maintenance',
  'other',
] as const;
type ExpenseRow = typeof financeExpenses.$inferSelect;

export const zExpense = z.object({
  id: zId(),
  clinicId: zId().nullable(),
  category: z.enum(EXPENSE_CATEGORIES),
  description: z.string(),
  supplier: z.string().nullable(),
  documentRef: z.string().nullable(),
  amountCents: z.number().int(),
  currency: z.string(),
  dueOn: z.string(),
  paidOn: z.string().nullable(),
  status: z.enum(['paid', 'open', 'overdue']),
  notes: z.string().nullable(),
  archived: z.boolean(),
  deletionReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const expenseOut = (e: ExpenseRow, today: string): z.input<typeof zExpense> => ({
  id: e.id,
  clinicId: e.clinicId,
  category: e.category,
  description: e.description,
  supplier: e.supplier,
  documentRef: e.documentRef,
  amountCents: e.amountCents,
  currency: e.currency,
  dueOn: e.dueOn,
  paidOn: e.paidOn,
  status: e.paidOn ? 'paid' : e.dueOn < today ? 'overdue' : 'open',
  notes: e.notes,
  archived: e.deletedAt !== null,
  deletionReason: e.deletionReason,
  createdAt: e.createdAt.toISOString(),
  updatedAt: e.updatedAt.toISOString(),
});

const snapshot = (e: ExpenseRow) => ({
  clinicId: e.clinicId,
  category: e.category,
  description: e.description,
  supplier: e.supplier,
  documentRef: e.documentRef,
  amountCents: e.amountCents,
  currency: e.currency,
  dueOn: e.dueOn,
  paidOn: e.paidOn,
  notes: e.notes,
});

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: viewScope };

/** The expense's own unit (or the organization) is where the key must be held. */
function requireOnExpense(ctx: ActionContext, key: string, clinicId: string | null) {
  const orgId = ctx.tenant.orgId as string;
  if (
    !ctx.perms?.can(key, clinicId ? { kind: 'clinic', orgId, clinicId } : { kind: 'organization', orgId })
  ) {
    throw new AppError('permission_denied', { details: { permission: key } });
  }
}

async function loadExpense(ctx: ActionContext, id: string, lock = false) {
  const q = ctx.tx
    .select()
    .from(financeExpenses)
    .where(and(eq(financeExpenses.id, id), eq(financeExpenses.organizationId, ctx.tenant.orgId as string)));
  const [e] = lock ? await q.for('update') : await q;
  if (!e) throw new AppError('not_found', { details: { resource: 'expense' } });
  return e;
}

async function assertClinic(ctx: ActionContext, clinicId: string | null | undefined) {
  if (!clinicId) return;
  const [c] = await ctx.tx
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, ctx.tenant.orgId as string)));
  if (!c) throw new AppError('validation_failed', { details: { fields: { clinicId: 'not_found' } } });
}

export const listExpenses = defineAction({
  ...base,
  id: 'finance.expenses.list',
  method: 'GET',
  path: '/finance/expenses',
  summary: S('Despesas', 'Expenses', 'Gastos'),
  permission: PERM.EXPENSE_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    allUnits: zAllUnits,
    status: z.enum(['open', 'overdue', 'paid', 'archived']).optional(),
    category: z.enum(EXPENSE_CATEGORIES).optional(),
    from: zDate().optional(),
    to: zDate().optional(),
  }),
  output: z.object({
    items: z.array(zExpense),
    nextCursor: z.string().nullable(),
    /** The organization's currency (the default for a new expense). */
    currency: z.string(),
    totals: z.array(
      z.object({ currency: z.string(), amountCents: z.number().int(), count: z.number().int() }),
    ),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const conds: (SQL | undefined)[] = [
      eq(financeExpenses.organizationId, view.orgId),
      view.clinicId ? eq(financeExpenses.clinicId, view.clinicId) : undefined,
      input.status === 'archived'
        ? sql`${financeExpenses.deletedAt} is not null`
        : sql`${financeExpenses.deletedAt} is null`,
      input.status === 'paid' ? sql`${financeExpenses.paidOn} is not null` : undefined,
      input.status === 'open'
        ? sql`${financeExpenses.paidOn} is null and ${financeExpenses.dueOn} >= ${view.today}::date`
        : undefined,
      input.status === 'overdue'
        ? sql`${financeExpenses.paidOn} is null and ${financeExpenses.dueOn} < ${view.today}::date`
        : undefined,
      input.category ? eq(financeExpenses.category, input.category) : undefined,
      input.from ? sql`${financeExpenses.dueOn} >= ${input.from}::date` : undefined,
      input.to ? sql`${financeExpenses.dueOn} <= ${input.to}::date` : undefined,
    ];
    const rows = await ctx.tx
      .select()
      .from(financeExpenses)
      .where(
        and(
          ...conds,
          cursor
            ? sql`(${financeExpenses.dueOn}, ${financeExpenses.id}) < (${cursor[0]}::date, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(sql`${financeExpenses.dueOn} desc`, sql`${financeExpenses.id} desc`)
      .limit(limit + 1);
    const totals = await ctx.tx
      .select({
        currency: financeExpenses.currency,
        amountCents: sql<number>`sum(${financeExpenses.amountCents})::bigint`,
        count: sql<number>`count(*)::int`,
      })
      .from(financeExpenses)
      .where(and(...conds))
      .groupBy(financeExpenses.currency)
      .orderBy(financeExpenses.currency);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((e) => expenseOut(e, view.today)),
      nextCursor: rows.length > limit && last ? encodeCursor([last.dueOn, last.id]) : null,
      currency: (await loadSettings(ctx.tx, view.orgId)).currency,
      totals: totals.map((t) => ({
        currency: t.currency,
        amountCents: Number(t.amountCents),
        count: t.count,
      })),
    };
  },
});

export const getExpense = defineAction({
  ...base,
  id: 'finance.expenses.get',
  method: 'GET',
  path: '/finance/expenses/{expenseId}',
  summary: S('Despesa', 'Expense', 'Gasto'),
  permission: PERM.EXPENSE_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ expenseId: zId(), allUnits: zAllUnits }),
  output: zExpense,
  handler: async (ctx, input) => {
    const e = await loadExpense(ctx, input.expenseId);
    requireOnExpense(ctx, PERM.EXPENSE_READ, e.clinicId);
    return expenseOut(e, (await viewOf(ctx, 'true')).today);
  },
});

const zExpenseFields = {
  clinicId: zId().nullable(),
  category: z.enum(EXPENSE_CATEGORIES),
  description: z.string().trim().min(2).max(300),
  supplier: z.string().trim().max(160).nullable(),
  documentRef: z.string().trim().max(80).nullable(),
  amountCents: z.number().int().min(1).max(100_000_000_000),
  currency: zCurrency(),
  dueOn: zDate(),
  paidOn: zDate().nullable(),
  notes: z.string().trim().max(1000).nullable(),
};

export const createExpense = defineAction({
  ...base,
  id: 'finance.expenses.create',
  method: 'POST',
  path: '/finance/expenses',
  summary: S('Lançar despesa', 'Record an expense', 'Registrar gasto'),
  permission: PERM.EXPENSE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    ...zExpenseFields,
    clinicId: zExpenseFields.clinicId.optional(),
    supplier: zExpenseFields.supplier.optional(),
    documentRef: zExpenseFields.documentRef.optional(),
    paidOn: zExpenseFields.paidOn.optional(),
    notes: zExpenseFields.notes.optional(),
    allUnits: zAllUnits,
  }),
  output: zExpense,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    // Default: the unit in the header (or the organization when there is none).
    const clinicId =
      input.clinicId === undefined
        ? input.allUnits === 'true'
          ? null
          : ctx.tenant.clinicId
        : input.clinicId;
    await assertClinic(ctx, clinicId);
    requireOnExpense(ctx, PERM.EXPENSE_MANAGE, clinicId);
    const view = await viewOf(ctx, 'true');
    if (input.paidOn && input.paidOn > view.today)
      throw new AppError('validation_failed', { details: { fields: { paidOn: 'not_in_future' } } });
    const [e] = await ctx.tx
      .insert(financeExpenses)
      .values({
        id: newId(),
        organizationId: view.orgId,
        clinicId,
        category: input.category,
        description: input.description,
        supplier: input.supplier || null,
        documentRef: input.documentRef || null,
        amountCents: input.amountCents,
        currency: input.currency,
        dueOn: input.dueOn,
        paidOn: input.paidOn ?? null,
        notes: input.notes || null,
        createdBy: actor.userId,
      })
      .returning();
    await ctx.audit({
      action: 'finance.expenses.create',
      targetType: 'finance_expense',
      targetId: e!.id,
      after: snapshot(e!),
    });
    return expenseOut(e!, view.today);
  },
});

export const updateExpense = defineAction({
  ...base,
  id: 'finance.expenses.update',
  method: 'PATCH',
  path: '/finance/expenses/{expenseId}',
  summary: S(
    'Editar despesa (inclusive marcar como paga)',
    'Edit an expense (including marking it paid)',
    'Editar gasto (incluso marcarlo como pagado)',
  ),
  permission: PERM.EXPENSE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    expenseId: zId(),
    allUnits: zAllUnits,
    clinicId: zExpenseFields.clinicId.optional(),
    category: zExpenseFields.category.optional(),
    description: zExpenseFields.description.optional(),
    supplier: zExpenseFields.supplier.optional(),
    documentRef: zExpenseFields.documentRef.optional(),
    amountCents: zExpenseFields.amountCents.optional(),
    currency: zExpenseFields.currency.optional(),
    dueOn: zExpenseFields.dueOn.optional(),
    paidOn: zExpenseFields.paidOn.optional(),
    notes: zExpenseFields.notes.optional(),
  }),
  output: zExpense,
  handler: async (ctx, input) => {
    const e = await loadExpense(ctx, input.expenseId, true);
    if (e.deletedAt) throw new AppError('invalid_state', { details: { archived: true } });
    requireOnExpense(ctx, PERM.EXPENSE_MANAGE, e.clinicId);
    if (input.clinicId !== undefined && input.clinicId !== e.clinicId) {
      await assertClinic(ctx, input.clinicId);
      requireOnExpense(ctx, PERM.EXPENSE_MANAGE, input.clinicId);
    }
    const view = await viewOf(ctx, 'true');
    if (input.paidOn && input.paidOn > view.today)
      throw new AppError('validation_failed', { details: { fields: { paidOn: 'not_in_future' } } });
    const set: Partial<typeof financeExpenses.$inferInsert> = {};
    for (const k of [
      'clinicId',
      'category',
      'description',
      'amountCents',
      'currency',
      'dueOn',
      'paidOn',
    ] as const) {
      if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
    }
    for (const k of ['supplier', 'documentRef', 'notes'] as const) {
      if (input[k] !== undefined) set[k] = input[k] || null;
    }
    if (Object.keys(set).length === 0) return expenseOut(e, view.today);
    const [after] = await ctx.tx
      .update(financeExpenses)
      .set(set)
      .where(eq(financeExpenses.id, e.id))
      .returning();
    const before = snapshot(e);
    const now = snapshot(after!);
    const changed = (Object.keys(now) as (keyof typeof now)[]).filter((k) => before[k] !== now[k]);
    await ctx.audit({
      action: 'finance.expenses.update',
      targetType: 'finance_expense',
      targetId: e.id,
      before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, now[k]])),
    });
    return expenseOut(after!, view.today);
  },
});

export const archiveExpense = defineAction({
  ...base,
  id: 'finance.expenses.archive',
  method: 'POST',
  path: '/finance/expenses/{expenseId}/archive',
  summary: S('Arquivar despesa', 'Archive an expense', 'Archivar gasto'),
  permission: PERM.EXPENSE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ expenseId: zId(), reason: zReason(), allUnits: zAllUnits }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const e = await loadExpense(ctx, input.expenseId, true);
    requireOnExpense(ctx, PERM.EXPENSE_MANAGE, e.clinicId);
    if (e.deletedAt) return OK;
    await ctx.tx
      .update(financeExpenses)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(financeExpenses.id, e.id));
    await ctx.audit({
      action: 'finance.expenses.archive',
      targetType: 'finance_expense',
      targetId: e.id,
      reason: input.reason,
      before: snapshot(e),
    });
    return OK;
  },
});

export const restoreExpense = defineAction({
  ...base,
  id: 'finance.expenses.restore',
  method: 'POST',
  path: '/finance/expenses/{expenseId}/restore',
  summary: S('Restaurar despesa arquivada', 'Restore an archived expense', 'Restaurar gasto archivado'),
  permission: PERM.EXPENSE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ expenseId: zId(), allUnits: zAllUnits }),
  output: zExpense,
  handler: async (ctx, input) => {
    const e = await loadExpense(ctx, input.expenseId, true);
    requireOnExpense(ctx, PERM.EXPENSE_MANAGE, e.clinicId);
    const view = await viewOf(ctx, 'true');
    if (!e.deletedAt) return expenseOut(e, view.today);
    const [after] = await ctx.tx
      .update(financeExpenses)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(financeExpenses.id, e.id))
      .returning();
    await ctx.audit({
      action: 'finance.expenses.restore',
      targetType: 'finance_expense',
      targetId: e.id,
      before: { archived: true, deletionReason: e.deletionReason },
      after: { archived: false },
    });
    return expenseOut(after!, view.today);
  },
});

export const expenseActions = [
  listExpenses,
  getExpense,
  createExpense,
  updateExpense,
  archiveExpense,
  restoreExpense,
];
