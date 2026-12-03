'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, Pill, SegmentedControl, Select, Skeleton, useToast } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { day, money } from './format';
import { EXPENSE_CATEGORIES, type Expense, type ExpenseCategory, type ExpensesPage } from './types';
import { EXPENSE_STATUS_PARAM, expenseStatus, withCarried, type ExpenseStatus } from './url';

const STATUS_TONE = { paid: 'ok', open: 'line', overdue: 'err' } as const;
type StatusOption = ExpenseStatus | 'all';

/**
 * /financeiro/despesas: the clinic's bills (rent, payroll, supplies…) by due day. Open and overdue
 * bills are listed whatever their date (what is pending now); paid, archived and "all" follow the
 * period. Each opens its sheet with its own URL; archiving keeps the record (law 3).
 */
export function ExpensesView() {
  const { t, locale, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const view = useFinanceView();
  const status = expenseStatus(view.params);
  const categoryParam = view.params.get('categoria');
  const category = (EXPENSE_CATEGORIES as readonly string[]).includes(categoryParam ?? '') ? (categoryParam as ExpenseCategory) : null;
  const pending = status === 'open' || status === 'overdue';
  const query = {
    ...(status ? { status } : {}),
    ...(category ? { category } : {}),
    ...(pending ? {} : { from: view.period.from, to: view.period.to }),
    ...(view.period.allUnits ? { allUnits: 'true' as const } : {}),
  };
  const fetchPage = (cursor?: string) => call((api) => api.GET('/finance/expenses', { params: { query: { ...query, ...(cursor ? { cursor } : {}) } } }));
  const { data, error } = useFinanceLoad('/financeiro/despesas', () => fetchPage(), [JSON.stringify(query), view.selection.clinicId]);
  const [more, setMore] = useState<{ key: string; items: Expense[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageKey = data ? `${JSON.stringify(query)}|${data.items[0]?.id ?? ''}|${data.nextCursor ?? ''}` : '';
  const extra = more && more.key === pageKey ? more : null;
  const items = [...(data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : (data?.nextCursor ?? null);
  const statusParam = (s: StatusOption) => (s === 'all' ? null : (Object.entries(EXPENSE_STATUS_PARAM).find(([, v]) => v === s)?.[0] ?? null));

  const loadMore = async (cursor: string | null) => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page: ExpensesPage = await fetchPage(cursor);
      setMore({ key: pageKey, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <FinanceFrame section="despesas" exportKind="expenses">
      <div className="fin-filters">
        <SegmentedControl<StatusOption>
          size="sm"
          aria-label={t('finance.expenses.status')}
          value={status ?? 'all'}
          onValueChange={(v) => view.set({ situacao: statusParam(v) })}
          options={[
            { value: 'all', label: t('finance.expenses.all') },
            { value: 'open', label: t('finance.expenseStatus.open') },
            { value: 'overdue', label: t('finance.expenseStatus.overdue') },
            { value: 'paid', label: t('finance.expenseStatus.paid') },
            { value: 'archived', label: t('finance.expenseStatus.archived') },
          ]}
        />
        <Select<ExpenseCategory | 'all'>
          size="sm"
          aria-label={t('finance.expenses.category')}
          value={category ?? 'all'}
          onValueChange={(v) => view.set({ categoria: v === 'all' ? null : v })}
          options={[{ value: 'all' as const, label: t('finance.expenses.allCategories') }, ...EXPENSE_CATEGORIES.map((c) => ({ value: c, label: t(`finance.category.${c}` as MessageKey) }))]}
        />
        {can('finance.expense.manage') && (
          <Button size="sm" href={withCarried('/financeiro/despesas/nova', view.carried)} leadingIcon={<Icon icon={Plus} />}>
            {t('finance.expenses.new')}
          </Button>
        )}
      </div>
      {pending && <p className="muted small fin-note">{t('finance.expenses.pendingHint')}</p>}
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={200} />}
      {data && data.totals.length > 0 && (
        <p className="fin-currencies fin-totals" aria-label={t('finance.expenses.totals')}>
          {data.totals.map((x) => (
            <span key={x.currency}>{t('finance.expenses.totalOf', { amount: money(x.amountCents, x.currency, locale), count: x.count })}</span>
          ))}
        </p>
      )}
      {data && (
        <Card padding="none" eyebrow={t('finance.nav.expenses')}>
          <DataTable<Expense>
            caption={t('finance.nav.expenses')}
            rows={items}
            rowKey={(e) => e.id}
            getRowHref={(e) => withCarried(`/financeiro/despesas/${e.id}`, view.carried)}
            primaryColumn="description"
            nextCursor={next}
            onLoadMore={(c) => void loadMore(c)}
            loadingMore={loadingMore}
            empty={<EmptyState size="compact" title={t('finance.expenses.none')} description={can('finance.expense.manage') ? t('finance.expenses.noneHint') : undefined} />}
            columns={[
              {
                key: 'description',
                header: t('finance.col.description'),
                cell: (e) => (
                  <span className="fin-cell-name">
                    {e.description}
                    <span className="muted small"> · {t(`finance.category.${e.category}` as MessageKey)}</span>
                  </span>
                ),
              },
              { key: 'supplier', header: t('finance.expense.supplier'), hideOnMobile: true, cell: (e) => e.supplier ?? '—' },
              { key: 'due', header: t('finance.col.due'), hideOnMobile: true, cell: (e) => day(e.dueOn, locale, true) },
              {
                key: 'status',
                header: t('finance.col.situation'),
                cell: (e) =>
                  e.archived ? (
                    <Pill size="sm" tone="neutral">
                      {t('finance.expenseStatus.archived')}
                    </Pill>
                  ) : (
                    <Pill size="sm" tone={STATUS_TONE[e.status]}>
                      {e.status === 'paid' && e.paidOn ? t('finance.expenses.paidOn', { date: day(e.paidOn, locale) }) : t(`finance.expenseStatus.${e.status}` as MessageKey)}
                    </Pill>
                  ),
              },
              { key: 'amount', header: t('finance.col.amount'), numeric: true, cell: (e) => money(e.amountCents, e.currency, locale) },
            ]}
          />
        </Card>
      )}
    </FinanceFrame>
  );
}
