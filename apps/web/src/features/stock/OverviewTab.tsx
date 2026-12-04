'use client';

import { DataTable, EmptyState, Pill, SearchField, Select } from '@af/ui';
import { useEffect, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { ExpiryBadge, KindPill, StockStatusPill } from './Badges';
import { quantity, withUnit } from './format';
import {
  HREF,
  OVERVIEW_FILTERS,
  PRODUCT_KINDS,
  withQuery,
  type Overview,
  type OverviewFilterSlug,
  type OverviewItem,
  type ProductKind,
} from './types';

const ALL = 'todos';

/** Debounced search text bound to `?<key>=` (`q` by default; one request per pause, not per key). */
export function useSearchText(q: string, setUrl: (next: Record<string, string | null>) => void, key = 'q') {
  const [text, setText] = useState(q);
  useEffect(() => {
    if (text.trim() === q) return;
    const id = setTimeout(() => setUrl({ [key]: text.trim() || null }), 300);
    return () => clearTimeout(id);
  }, [text, q, setUrl, key]);
  return [text, setText] as const;
}

/** Overview by product: quantities per location, minimums, expiry, days left and what to order. */
export function OverviewTab({
  overview,
  kind,
  status,
  q,
  locationId,
  query,
  setUrl,
}: {
  overview: Overview;
  kind: ProductKind | null;
  status: OverviewFilterSlug | null;
  q: string;
  locationId: string | null;
  query: string;
  setUrl: (next: Record<string, string | null>) => void;
}) {
  const { t, locale } = useApp();
  const [text, setText] = useSearchText(q, setUrl);
  const filtered = Boolean(kind || status || q || locationId);
  const packages = (p: OverviewItem, n: number) =>
    t('stock.packages', { n: quantity(n, locale, 2) }) +
    (p.quantityPerPackage !== 1 ? ` · ${withUnit(t, n * p.quantityPerPackage, p.stockUnit, locale)}` : '');

  return (
    <section className="stock-section" aria-label={t('stock.tab.visao')}>
      <div className="stock-toolbar">
        <SearchField
          className="stock-toolbar__search"
          value={text}
          onValueChange={setText}
          onSearch={(v) => setUrl({ q: v.trim() || null })}
          placeholder={t('stock.search.product')}
          aria-label={t('stock.search.product')}
        />
        <Select
          size="sm"
          aria-label={t('stock.filter.status')}
          value={status ?? ALL}
          onValueChange={(v) => setUrl({ status: v === ALL ? null : v })}
          options={[
            { value: ALL, label: t('stock.filter.allStatuses') },
            ...(Object.keys(OVERVIEW_FILTERS) as OverviewFilterSlug[]).map((s) => ({
              value: s,
              label: t(`stock.filter.status.${s}`),
            })),
          ]}
        />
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
        {overview.locations.length > 0 && (
          <Select
            size="sm"
            aria-label={t('stock.filter.location')}
            value={locationId ?? ALL}
            onValueChange={(v) => setUrl({ local: v === ALL ? null : v })}
            options={[
              { value: ALL, label: t('stock.filter.allLocations') },
              ...overview.locations.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
        )}
      </div>
      <DataTable
        caption={t('stock.tab.visao')}
        rows={overview.items}
        rowKey={(p) => p.id}
        getRowHref={(p) => withQuery(HREF.product(p.id), query)}
        empty={
          <EmptyState
            size="compact"
            title={filtered ? t('stock.overview.noMatch') : t('stock.overview.empty')}
            description={filtered ? undefined : t('stock.overview.emptyHint')}
          />
        }
        columns={[
          {
            key: 'product',
            header: t('stock.col.product'),
            cell: (p) => (
              <span className="stock-cell">
                <strong>{p.name}</strong>
                <span className="stock-pills">
                  <KindPill kind={p.kind} />
                  {p.hyaluronidaseGuard && (
                    <Pill size="sm" tone="ink">
                      {t('stock.hyal.guarded')}
                    </Pill>
                  )}
                </span>
              </span>
            ),
          },
          {
            key: 'stock',
            header: t('stock.col.inStock'),
            cell: (p) => (
              <span className="stock-cell">
                <span>{packages(p, p.usablePackages)}</span>
                {overview.locations.length > 0 &&
                  p.byLocation.map((b) => (
                    <span
                      key={b.locationId ?? 'none'}
                      className={`small ${b.belowMinimum ? 'stock-bad' : 'muted'}`}
                    >
                      {(b.locationName ?? t('stock.location.none')) +
                        ': ' +
                        withUnit(t, b.usable, p.stockUnit, locale)}
                      {b.minPackages !== null ? ` · ${t('stock.minShort', { n: b.minPackages })}` : ''}
                    </span>
                  ))}
                {p.expired > 0 && (
                  <span className="small stock-bad">
                    {t('stock.expiredBlocked', { qty: withUnit(t, p.expired, p.stockUnit, locale) })}
                  </span>
                )}
              </span>
            ),
          },
          {
            key: 'expiry',
            header: t('stock.col.expiry'),
            hideOnMobile: true,
            cell: (p) =>
              p.nextExpiry ? (
                <span className="stock-cell">
                  <ExpiryBadge expiresOn={p.nextExpiry} today={overview.today} />
                  {p.useFirst && (
                    <span className="small muted">{t('stock.useFirst', { code: p.useFirst.code })}</span>
                  )}
                </span>
              ) : (
                <span className="muted small">—</span>
              ),
          },
          {
            key: 'min',
            header: t('stock.col.minimum'),
            hideOnMobile: true,
            numeric: true,
            cell: (p) => (
              <span className="stock-cell">
                <span>{t('stock.minReorder', { min: p.minPackages, reorder: p.reorderPointPackages })}</span>
                {!p.hasUnitRule && <span className="small muted">{t('stock.rule.productDefault')}</span>}
              </span>
            ),
          },
          {
            key: 'days',
            header: t('stock.col.daysLeft'),
            hideOnMobile: true,
            numeric: true,
            cell: (p) =>
              p.daysLeft === null ? (
                <span className="muted small">{t('stock.daysLeft.noUse')}</span>
              ) : p.daysLeftCapped ? (
                t('stock.daysLeft.capped')
              ) : (
                t('stock.daysLeft.n', { n: Math.floor(p.daysLeft) })
              ),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            cell: (p) => (
              <span className="stock-cell">
                <StockStatusPill status={p.status} />
                {p.suggestedPackages > 0 && (
                  <span className="small">{t('stock.suggested', { n: p.suggestedPackages })}</span>
                )}
                {p.incomingPackages > 0 && (
                  <span className="small muted">{t('stock.incoming', { n: p.incomingPackages })}</span>
                )}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}
