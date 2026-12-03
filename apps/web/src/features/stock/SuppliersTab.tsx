'use client';

import { Button, DataTable, EmptyState, Pill, SearchField, Toggle } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { money } from './format';
import { usePaged } from './hooks';
import { useSearchText } from './OverviewTab';
import { HREF, withQuery, type Supplier } from './types';

/** Suppliers of the organization: lead time, minimum order and the products each one supplies. */
export function SuppliersTab({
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
  const q = params.get('q')?.trim() ?? '';
  const archived = params.get('arquivados') === '1';
  const [text, setText] = useSearchText(q, setUrl);
  const list = usePaged<Supplier>(`${q}|${archived}`, atHome, (cursor) =>
    call((api) =>
      api.GET('/purchasing/suppliers', {
        params: {
          query: {
            limit: 30,
            ...(cursor ? { cursor } : {}),
            ...(q ? { q } : {}),
            ...(archived ? { archived: true } : {}),
          },
        },
      }),
    ),
  );
  const manage = can('purchasing.supplier.manage');
  return (
    <section className="stock-section" aria-label={t('stock.tab.fornecedores')}>
      <div className="stock-toolbar">
        <SearchField
          className="stock-toolbar__search"
          value={text}
          onValueChange={setText}
          onSearch={(v) => setUrl({ q: v.trim() || null })}
          placeholder={t('purchasing.supplier.search')}
          aria-label={t('purchasing.supplier.search')}
        />
        {manage && (
          <label className="stock-toggle">
            <Toggle
              size="sm"
              checked={archived}
              onCheckedChange={(v) => setUrl({ arquivados: v ? '1' : null })}
              aria-label={t('purchasing.supplier.showArchived')}
            />
            <span aria-hidden="true">{t('purchasing.supplier.showArchived')}</span>
          </label>
        )}
        {manage && (
          <Button
            size="sm"
            href={withQuery(HREF.newSupplier, query)}
            leadingIcon={<Plus aria-hidden="true" />}
          >
            {t('purchasing.supplier.new')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('stock.tab.fornecedores')}
        rows={list.rows ?? []}
        loading={list.rows === null && !list.failed}
        rowKey={(s) => s.id}
        getRowHref={(s) => withQuery(HREF.supplier(s.id), query)}
        nextCursor={list.cursor}
        onLoadMore={() => void list.more()}
        loadingMore={list.loadingMore}
        empty={
          <EmptyState
            size="compact"
            title={
              list.failed
                ? t('stock.loadFailed')
                : q
                  ? t('purchasing.supplier.noMatch')
                  : archived
                    ? t('purchasing.supplier.noArchived')
                    : t('purchasing.supplier.empty')
            }
            description={!q && !archived && !list.failed ? t('purchasing.supplier.emptyHint') : undefined}
          />
        }
        columns={[
          {
            key: 'name',
            header: t('purchasing.col.supplier'),
            cell: (s) => (
              <span className="stock-cell">
                <strong>{s.name}</strong>
                {(s.contactName || s.phone || s.email) && (
                  <span className="small muted">
                    {[s.contactName, s.phone, s.email].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
            ),
          },
          {
            key: 'lead',
            header: t('purchasing.col.leadTime'),
            numeric: true,
            cell: (s) => t('purchasing.supplier.days', { n: s.leadTimeDays }),
          },
          {
            key: 'products',
            header: t('purchasing.col.products'),
            numeric: true,
            hideOnMobile: true,
            cell: (s) => s.productCount,
          },
          {
            key: 'min',
            header: t('purchasing.col.minOrder'),
            numeric: true,
            hideOnMobile: true,
            cell: (s) => money(s.minOrder, locale),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            hideOnMobile: true,
            cell: (s) => (
              <Pill size="sm" tone={s.archived ? 'line' : s.active ? 'ok' : 'neutral'}>
                {s.archived
                  ? t('purchasing.supplier.archived')
                  : s.active
                    ? t('purchasing.supplier.active')
                    : t('purchasing.supplier.inactive')}
              </Pill>
            ),
          },
        ]}
      />
    </section>
  );
}
