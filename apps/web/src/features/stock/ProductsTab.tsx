'use client';

import { Button, DataTable, EmptyState, Pill, Select, Toggle } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { KindPill } from './Badges';
import { withUnit } from './format';
import { useLoaded } from './hooks';
import {
  HREF,
  PRODUCT_KINDS,
  parseKind,
  withQuery,
  type ArchivedProduct,
  type CatalogProduct,
} from './types';

const ALL = 'todos';
type Row = CatalogProduct & { archivedReason?: string | null };

/** The organization's product catalog (what is applied and stocked), archived products on a toggle. */
export function ProductsTab({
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
  const kind = parseKind(params.get('tipo'));
  const archived = params.get('arquivados') === '1';
  const list = useLoaded<Row[]>(`${kind}|${archived}`, atHome, async () => {
    if (archived) {
      const r = await call((api) => api.GET('/products/archived'));
      return r.items.filter((p: ArchivedProduct) => !kind || p.kind === kind);
    }
    const r = await call((api) =>
      api.GET('/products', { params: { query: { includeInactive: true, ...(kind ? { kind } : {}) } } }),
    );
    return r.items;
  });
  return (
    <section className="stock-section" aria-label={t('stock.tab.produtos')}>
      <div className="stock-toolbar">
        <Select
          size="sm"
          aria-label={t('stock.filter.kind')}
          value={kind ?? ALL}
          onValueChange={(v) => setUrl({ tipo: v === ALL ? null : v })}
          options={[
            { value: ALL, label: t('stock.filter.allKinds') },
            ...PRODUCT_KINDS.map((k) => ({ value: k, label: t(`stock.kind.${k}`) })),
          ]}
        />
        {can('stock.product.archive') && (
          <label className="stock-toggle">
            <Toggle
              size="sm"
              checked={archived}
              onCheckedChange={(v) => setUrl({ arquivados: v ? '1' : null })}
              aria-label={t('stock.product.showArchived')}
            />
            <span aria-hidden="true">{t('stock.product.showArchived')}</span>
          </label>
        )}
        <span className="stock-toolbar__spacer" />
        {can('stock.product.manage') && (
          <Button
            size="sm"
            href={withQuery(HREF.newProduct, query)}
            leadingIcon={<Plus aria-hidden="true" />}
          >
            {t('stock.product.new')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('stock.tab.produtos')}
        rows={list.data ?? []}
        loading={list.data === null && !list.failed}
        rowKey={(p) => p.id}
        getRowHref={(p) => withQuery(HREF.product(p.id), query)}
        empty={
          <EmptyState
            size="compact"
            title={
              list.failed
                ? t('stock.loadFailed')
                : archived
                  ? t('stock.product.noArchived')
                  : t('stock.product.empty')
            }
            description={!archived && !list.failed ? t('stock.product.emptyHint') : undefined}
          />
        }
        columns={[
          {
            key: 'name',
            header: t('stock.col.product'),
            cell: (p) => (
              <span className="stock-cell">
                <strong>{p.name}</strong>
                {(p.manufacturer || p.registration) && (
                  <span className="small muted">
                    {[p.manufacturer, p.registration].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
            ),
          },
          { key: 'kind', header: t('stock.col.kind'), cell: (p) => <KindPill kind={p.kind} /> },
          {
            key: 'package',
            header: t('stock.col.package'),
            hideOnMobile: true,
            cell: (p) =>
              t('stock.product.perPackage', { qty: withUnit(t, p.quantityPerPackage, p.stockUnit, locale) }),
          },
          {
            key: 'min',
            header: t('stock.col.minimum'),
            numeric: true,
            hideOnMobile: true,
            cell: (p) => t('stock.minReorder', { min: p.minStockPackages, reorder: p.reorderPackages }),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            cell: (p) => (
              <Pill size="sm" tone={archived ? 'line' : p.active ? 'ok' : 'neutral'}>
                {archived
                  ? t('stock.product.archived')
                  : p.active
                    ? t('stock.product.active')
                    : t('stock.product.inactive')}
              </Pill>
            ),
          },
        ]}
      />
    </section>
  );
}
