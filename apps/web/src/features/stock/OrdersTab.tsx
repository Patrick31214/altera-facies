'use client';

import { Button, DataTable, EmptyState, Select, Toggle } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { OrderStatusPill } from './Badges';
import { calendarDate, money } from './format';
import { usePaged } from './hooks';
import {
  HREF,
  ORDER_FILTERS,
  parseOrderFilter,
  withQuery,
  type OrderFilterSlug,
  type OrderSummary,
} from './types';

/** Purchase orders of the unit: open ones by default, with overdue ones flagged. */
export function OrdersTab({
  atHome,
  params,
  query,
  setUrl,
}: {
  atHome: boolean;
  params: URLSearchParams;
  query: string;
  setUrl: (next: Record<string, string | null>) => void;
}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const filter = parseOrderFilter(params.get('situacao'));
  const archived = params.get('arquivados') === '1';
  const list = usePaged<OrderSummary>(`${filter}|${archived}`, atHome, (cursor) =>
    call((api) =>
      api.GET('/purchasing/orders', {
        params: {
          query: {
            limit: 30,
            ...(cursor ? { cursor } : {}),
            ...(archived ? { archived: true } : { status: ORDER_FILTERS[filter] }),
          },
        },
      }),
    ),
  );
  return (
    <section className="stock-section" aria-label={t('stock.tab.pedidos')}>
      <div className="stock-toolbar">
        {!archived && (
          <Select
            size="sm"
            aria-label={t('purchasing.order.filter')}
            value={filter}
            onValueChange={(v) => setUrl({ situacao: v === 'abertos' ? null : v })}
            options={(Object.keys(ORDER_FILTERS) as OrderFilterSlug[]).map((f) => ({
              value: f,
              label: t(`purchasing.order.filter.${f}`),
            }))}
          />
        )}
        <label className="stock-toggle">
          <Toggle
            size="sm"
            checked={archived}
            onCheckedChange={(v) => setUrl({ arquivados: v ? '1' : null })}
            aria-label={t('purchasing.order.showArchived')}
          />
          <span aria-hidden="true">{t('purchasing.order.showArchived')}</span>
        </label>
        <span className="stock-toolbar__spacer" />
        {can('purchasing.order.write') && (
          <Button
            size="sm"
            href={withQuery(HREF.newOrder(), query)}
            leadingIcon={<Plus aria-hidden="true" />}
          >
            {t('purchasing.order.new')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('stock.tab.pedidos')}
        rows={list.rows ?? []}
        loading={list.rows === null && !list.failed}
        rowKey={(o) => o.id}
        getRowHref={(o) => withQuery(HREF.order(o.id), query)}
        nextCursor={list.cursor}
        onLoadMore={() => void list.more()}
        loadingMore={list.loadingMore}
        empty={
          <EmptyState
            size="compact"
            title={list.failed ? t('stock.loadFailed') : t('purchasing.order.empty')}
            description={list.failed ? undefined : t('purchasing.order.emptyHint')}
          />
        }
        columns={[
          {
            key: 'number',
            header: t('purchasing.col.order'),
            cell: (o) => (
              <span className="stock-cell">
                <strong>{t('purchasing.order.number', { n: o.number })}</strong>
                <span className="small">{o.supplier.name}</span>
              </span>
            ),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            cell: (o) => <OrderStatusPill status={o.status} overdue={o.overdue} archived={o.archived} />,
          },
          {
            key: 'packages',
            header: t('purchasing.col.received'),
            numeric: true,
            hideOnMobile: true,
            cell: (o) =>
              t('purchasing.order.receivedOf', { received: o.packagesReceived, ordered: o.packagesOrdered }),
          },
          {
            key: 'expected',
            header: t('purchasing.col.expected'),
            hideOnMobile: true,
            cell: (o) => (o.expectedOn ? calendarDate(o.expectedOn, locale) : '—'),
          },
          {
            key: 'total',
            header: t('purchasing.col.total'),
            numeric: true,
            cell: (o) => (
              <span className="stock-cell">
                <span>{money(o.total, locale)}</span>
                {o.hasUnpricedLines && <span className="small muted">{t('purchasing.order.unpriced')}</span>}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}
