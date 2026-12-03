'use client';

import { Button, DatePicker, Field, MoneyInput, Pill, Select, Skeleton, Textarea, TextInput, ToggleRow, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { fieldMessage } from './fields';
import { currencyOptions, day } from './format';
import { EXPENSE_CATEGORIES, type Expense, type ExpenseCategory } from './types';
import { carriedQuery, todayIn } from './url';

const ORG = '__org__';

/**
 * One expense (sheet over /financeiro/despesas, its own URL): `/financeiro/despesas/nova` creates,
 * `/financeiro/despesas/<id>` shows and edits it, marks it paid, archives it with a reason (kept and
 * restorable, law 3) or restores it. Saving closes the sheet with "Alterações salvas" (law 12).
 */
export function ExpenseSheet({ mode, expenseId }: { mode: 'intercepted' | 'page'; expenseId: string | null }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet mode={mode} parentHref={`/financeiro/despesas${carriedQuery(params)}`} title={expenseId ? t('finance.expense.title') : t('finance.expenses.new')} eyebrow={t('finance.nav.expenses')}>
      <ExpenseBody expenseId={expenseId} allUnits={params.get('unidades') === 'todas'} />
    </RouteSheet>
  );
}

interface Draft {
  clinicId: string | null;
  category: ExpenseCategory | '';
  description: string;
  supplier: string;
  documentRef: string;
  amountCents: number | null;
  currency: string;
  dueOn: string | null;
  paid: boolean;
  paidOn: string | null;
  notes: string;
}

function draftOf(e: Expense): Draft {
  return {
    clinicId: e.clinicId,
    category: e.category,
    description: e.description,
    supplier: e.supplier ?? '',
    documentRef: e.documentRef ?? '',
    amountCents: e.amountCents,
    currency: e.currency,
    dueOn: e.dueOn,
    paid: e.paidOn !== null,
    paidOn: e.paidOn,
    notes: e.notes ?? '',
  };
}

function ExpenseBody({ expenseId, allUnits }: { expenseId: string | null; allUnits: boolean }) {
  const { t, can, locale, session, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const today = todayIn(session?.user.timeZone ?? 'America/Sao_Paulo');
  const units = session?.memberships.find((m) => m.organizationId === selection.orgId)?.clinics ?? [];
  const au = allUnits ? { allUnits: 'true' as const } : {};
  const [expense, setExpense] = useState<Expense | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [orgCurrency, setOrgCurrency] = useState('');
  const [missing, setMissing] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [archiving, setArchiving] = useState(false);

  useEffect(() => {
    let live = true;
    const load = expenseId
      ? call((api) => api.GET('/finance/expenses/{expenseId}', { params: { path: { expenseId }, query: au } })).then((e) => {
          if (!live) return;
          setExpense(e);
          setDraft(draftOf(e));
        })
      : call((api) => api.GET('/finance/expenses', { params: { query: { limit: 1, ...au } } })).then((p) => {
          if (!live) return;
          setOrgCurrency(p.currency);
          setDraft({ clinicId: allUnits ? null : selection.clinicId, category: '', description: '', supplier: '', documentRef: '', amountCents: null, currency: p.currency, dueOn: today, paid: false, paidOn: null, notes: '' });
        });
    load.catch((e: unknown) => live && setMissing(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per expense
  }, [expenseId]);

  if (missing) return <ActionError error={missing} />;
  if (!draft) return <Skeleton height={320} />;
  const manage = can('finance.expense.manage', draft.clinicId && selection.orgId ? { kind: 'clinic', orgId: selection.orgId, clinicId: draft.clinicId } : selection.orgId ? { kind: 'organization', orgId: selection.orgId } : { kind: 'any' });
  const archived = expense?.archived ?? false;
  const editable = manage && !archived;
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const valid = !!draft.category && draft.description.trim().length > 0 && draft.amountCents !== null && draft.amountCents > 0 && !!draft.dueOn && /^[A-Z]{3}$/.test(draft.currency) && (!draft.paid || !!draft.paidOn);

  const run = async (key: string, fn: () => Promise<unknown>, close: boolean) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      if (close) overlay.closeAfterSave();
      else toast.success();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run(
      'save',
      () => {
        const body = {
          clinicId: draft.clinicId,
          category: draft.category as ExpenseCategory,
          description: draft.description.trim(),
          supplier: draft.supplier.trim() || null,
          documentRef: draft.documentRef.trim() || null,
          amountCents: draft.amountCents ?? 0,
          currency: draft.currency,
          dueOn: draft.dueOn ?? today,
          paidOn: draft.paid ? draft.paidOn : null,
          notes: draft.notes.trim() || null,
          ...au,
        };
        return expenseId ? call((api) => api.PATCH('/finance/expenses/{expenseId}', { params: { path: { expenseId } }, body })) : call((api) => api.POST('/finance/expenses', { body }));
      },
      true,
    );

  const markPaid = () => run('paid', () => call((api) => api.PATCH('/finance/expenses/{expenseId}', { params: { path: { expenseId: expenseId as string } }, body: { paidOn: today, ...au } })), true);

  const restore = () =>
    run(
      'restore',
      async () => {
        await call((api) => api.POST('/finance/expenses/{expenseId}/restore', { params: { path: { expenseId: expenseId as string } }, body: au }));
        const e = await call((api) => api.GET('/finance/expenses/{expenseId}', { params: { path: { expenseId: expenseId as string }, query: au } }));
        setExpense(e);
        setDraft(draftOf(e));
      },
      false,
    );

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && editable) void save();
      }}
    >
      {expense && (
        <p className="fin-sheet-status">
          {archived ? (
            <Pill tone="neutral">{t('finance.expenseStatus.archived')}</Pill>
          ) : (
            <Pill tone={expense.status === 'paid' ? 'ok' : expense.status === 'overdue' ? 'err' : 'line'}>{t(`finance.expenseStatus.${expense.status}` as MessageKey)}</Pill>
          )}
          {archived && expense.deletionReason && <span className="muted small">{t('finance.expense.archivedBecause', { reason: expense.deletionReason })}</span>}
        </p>
      )}
      {units.length > 1 && (
        <Field label={t('finance.expense.unit')}>
          <Select
            value={draft.clinicId ?? ORG}
            disabled={!editable}
            onValueChange={(v) => set({ clinicId: v === ORG ? null : v })}
            options={[{ value: ORG, label: t('finance.expense.wholeOrganization') }, ...units.map((u) => ({ value: u.id, label: u.name }))]}
          />
        </Field>
      )}
      <Field label={t('finance.expense.category')} required error={fieldMessage(t, error, 'category')}>
        <Select<ExpenseCategory> value={draft.category} disabled={!editable} onValueChange={(v) => set({ category: v })} options={EXPENSE_CATEGORIES.map((c) => ({ value: c, label: t(`finance.category.${c}` as MessageKey) }))} />
      </Field>
      <Field label={t('finance.expense.description')} required error={fieldMessage(t, error, 'description')}>
        <TextInput value={draft.description} disabled={!editable} maxLength={200} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <div className="fin-row2">
        <Field label={t('finance.expense.amount')} required error={fieldMessage(t, error, 'amountCents')}>
          <MoneyInput value={draft.amountCents} currency={draft.currency} disabled={!editable} onValueChange={(v) => set({ amountCents: v })} />
        </Field>
        <Field label={t('finance.expense.currency')} required error={fieldMessage(t, error, 'currency')}>
          <Select value={draft.currency} disabled={!editable} onValueChange={(v) => set({ currency: v })} options={currencyOptions(locale, [orgCurrency, expense?.currency ?? ''])} />
        </Field>
      </div>
      <Field label={t('finance.expense.dueOn')} required error={fieldMessage(t, error, 'dueOn')}>
        <DatePicker value={draft.dueOn} disabled={!editable} onValueChange={(v) => set({ dueOn: v })} />
      </Field>
      <ToggleRow label={t('finance.expense.paid')} checked={draft.paid} disabled={!editable} onCheckedChange={(c) => set({ paid: c, paidOn: c ? (draft.paidOn ?? today) : null })} />
      {draft.paid && (
        <Field label={t('finance.expense.paidOn')} required error={fieldMessage(t, error, 'paidOn')}>
          <DatePicker value={draft.paidOn} max={today} disabled={!editable} onValueChange={(v) => set({ paidOn: v })} />
        </Field>
      )}
      <div className="fin-row2">
        <Field label={t('finance.expense.supplier')} optional>
          <TextInput value={draft.supplier} disabled={!editable} maxLength={200} onChange={(e) => set({ supplier: e.target.value })} />
        </Field>
        <Field label={t('finance.expense.documentRef')} optional hint={t('finance.expense.documentRefHint')}>
          <TextInput value={draft.documentRef} disabled={!editable} maxLength={120} onChange={(e) => set({ documentRef: e.target.value })} />
        </Field>
      </div>
      <Field label={t('finance.expense.notes')} optional>
        <Textarea autoGrow value={draft.notes} disabled={!editable} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
      {expense && <p className="muted small">{t('finance.expense.updated', { date: day(expense.updatedAt.slice(0, 10), locale, true) })}</p>}
      <ActionError error={error} />
      {manage && (
        <div className="fin-actions">
          {archived ? (
            <Button type="button" loading={busy === 'restore'} onClick={() => void restore()}>
              {t('finance.expense.restore')}
            </Button>
          ) : (
            <>
              {expense && (
                <Button type="button" variant="quiet" onClick={() => setArchiving(true)}>
                  {t('finance.expense.archive')}
                </Button>
              )}
              {expense && expense.paidOn === null && (
                <Button type="button" variant="ghost" loading={busy === 'paid'} onClick={() => void markPaid()}>
                  {t('finance.expense.markPaid')}
                </Button>
              )}
              <Button type="submit" loading={busy === 'save'} disabled={!valid}>
                {t('common.save')}
              </Button>
            </>
          )}
        </div>
      )}
      <ReasonModal
        open={archiving}
        onOpenChange={setArchiving}
        danger
        title={t('finance.expense.archiveTitle')}
        description={t('finance.expense.archiveBody')}
        confirmLabel={t('finance.expense.archive')}
        onConfirm={async (reason) => {
          await call((api) => api.POST('/finance/expenses/{expenseId}/archive', { params: { path: { expenseId: expenseId as string } }, body: { reason, ...au } }));
          overlay.closeAfterSave();
        }}
      />
    </form>
  );
}
