'use client';

import { Button, EmptyState, KpiTile, PillTabs, Skeleton, TopBar } from '@af/ui';
import { GearSix, Package } from '@af/ui/icons';
import Link from 'next/link';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { lazyView } from '@/lib/lazy';
import { HyaluronidaseCard } from './HyaluronidaseCard';
import { useLoaded, useStockUrl } from './hooks';
import { OverviewTab } from './OverviewTab';
import {
  HREF,
  OVERVIEW_FILTERS,
  parseKind,
  parseOverviewFilter,
  parseTab,
  parseUuid,
  type StockTab,
} from './types';
import './stock.css';

/* Only the open tab's code is loaded: the overview is the default, the others arrive as their own chunks. */
const AlertsTab = lazyView(() => import('./AlertsTab').then((m) => m.AlertsTab));
const LotsTab = lazyView(() => import('./LotsTab').then((m) => m.LotsTab));
const OrdersTab = lazyView(() => import('./OrdersTab').then((m) => m.OrdersTab));
const ProductsTab = lazyView(() => import('./ProductsTab').then((m) => m.ProductsTab));
const SuggestionsTab = lazyView(() => import('./SuggestionsTab').then((m) => m.SuggestionsTab));
const SuppliersTab = lazyView(() => import('./SuppliersTab').then((m) => m.SuppliersTab));

/** Which permission each tab needs (the server enforces; tabs only hide). */
const TAB_PERMISSION: Record<StockTab, string> = {
  visao: 'stock.lot.read',
  lotes: 'stock.lot.read',
  pedidos: 'purchasing.order.read',
  sugestoes: 'purchasing.suggestion.read',
  fornecedores: 'purchasing.supplier.read',
  produtos: 'stock.product.read',
  alertas: 'stock.alert.read',
};

/**
 * Smart Stock & Purchase (/estoque): the hyaluronidase safety card, the unit's figures, and tabs for
 * the overview by product, lots by expiry, purchase orders, suggestions, suppliers, the product
 * catalog and stock alerts. Tab and filters live in the URL; every row opens an overlay.
 */
export function StockHome() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const { params, setUrl, atHome, query } = useStockUrl();
  const tabs = (Object.keys(TAB_PERMISSION) as StockTab[]).filter((k) => can(TAB_PERMISSION[k]));
  const requested = parseTab(params.get('aba'));
  const tab = tabs.includes(requested) ? requested : (tabs[0] ?? 'visao');
  // The overview's filters apply to its own tab only (other tabs read the same query keys).
  const onOverview = tab === 'visao';
  const kind = onOverview ? parseKind(params.get('tipo')) : null;
  const status = onOverview ? parseOverviewFilter(params.get('status')) : null;
  const q = onOverview ? (params.get('q')?.trim() ?? '') : '';
  const locationId = onOverview ? parseUuid(params.get('local')) : null;
  const canRead = can('stock.lot.read');

  // The overview carries the unit's figures and the hyaluronidase card for every tab.
  const key = `${selection.clinicId}|${kind}|${status}|${q}|${locationId}`;
  const overview = useLoaded(key, atHome, () =>
    call((api) =>
      api.GET('/stock/overview', {
        params: {
          query: {
            ...(kind ? { kind } : {}),
            ...(status ? { filter: OVERVIEW_FILTERS[status] } : {}),
            ...(q ? { q } : {}),
            ...(locationId ? { locationId } : {}),
          },
        },
      }),
    ),
  );
  const data = overview.data;
  const counts = data?.counts;

  const header = (
    <TopBar
      title={t('stock.title')}
      subtitle={t('stock.subtitle')}
      actions={
        <>
          {can('stock.lot.receive') && selection.clinicId && (
            <Button size="sm" href={HREF.receive()} leadingIcon={<Package aria-hidden="true" />}>
              {t('stock.receive.action')}
            </Button>
          )}
          {can('stock.alert.read') && selection.clinicId && (
            <Button
              size="sm"
              variant="ghost"
              href={HREF.settings}
              leadingIcon={<GearSix aria-hidden="true" />}
            >
              {t('stock.settings.action')}
            </Button>
          )}
          <ClinicTopActions />
        </>
      }
    />
  );

  if (!selection.clinicId) {
    return (
      <div className="page stock">
        {header}
        <EmptyState title={t('stock.noUnit.title')} description={t('stock.noUnit.description')} />
      </div>
    );
  }
  if (!canRead) {
    return (
      <div className="page stock">
        {header}
        <EmptyState title={t('stock.denied.title')} description={t('stock.denied.description')} />
      </div>
    );
  }

  const kpi = (
    href: string,
    label: string,
    value: number | undefined,
    caption: string,
    tone: 'muted' | 'ok' | 'warn' | 'danger',
  ) => (
    <Link href={href} className="stock-kpi" scroll={false}>
      <KpiTile
        label={label}
        value={value === undefined ? '—' : value}
        caption={caption}
        captionTone={value ? tone : 'muted'}
      />
    </Link>
  );

  return (
    <div className="page stock">
      {header}
      {overview.failed && !data ? (
        <EmptyState
          title={t('stock.loadFailed')}
          action={
            <Button size="sm" variant="ghost" onClick={overview.reload}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : !data || !counts ? (
        <Skeleton height={180} />
      ) : (
        <>
          <div className="stock-top">
            <HyaluronidaseCard
              card={data.hyaluronidase}
              today={data.today}
              timeZone={data.timeZone}
              focus={params.get('secao') === 'hialuronidase'}
              onChanged={overview.reload}
            />
            <div className="stock-kpis">
              {kpi(
                '/estoque?status=abaixo-do-minimo',
                t('stock.kpi.belowMinimum'),
                counts.belowMinimum,
                counts.out ? t('stock.kpi.out', { n: counts.out }) : t('stock.kpi.belowMinimumCaption'),
                'danger',
              )}
              {kpi(
                '/estoque?aba=lotes&validade=30',
                t('stock.kpi.expiring'),
                counts.expiring30,
                t('stock.kpi.expiringCaption', { d60: counts.expiring60, d90: counts.expiring90 }),
                'warn',
              )}
              {kpi(
                '/estoque?aba=lotes&validade=vencidos',
                t('stock.kpi.expired'),
                counts.expiredLots,
                t('stock.kpi.expiredCaption'),
                'danger',
              )}
              {kpi(
                '/estoque?status=repor',
                t('stock.kpi.reorder'),
                counts.reorder,
                t('stock.kpi.openOrders', { n: counts.openOrders }),
                'warn',
              )}
            </div>
          </div>
        </>
      )}
      {tabs.length > 1 && (
        <PillTabs
          aria-label={t('stock.tabs')}
          className="stock-tabs"
          size="sm"
          items={tabs.map((k) => ({
            value: k,
            label: t(`stock.tab.${k}`),
            ...(k === 'alertas' && counts?.openAlerts ? { count: counts.openAlerts } : {}),
            ...(k === 'pedidos' && counts?.openOrders ? { count: counts.openOrders } : {}),
          }))}
          value={tab}
          onValueChange={(v) => {
            // Each tab keeps only its own filters.
            setUrl({
              aba: v === 'visao' ? null : v,
              status: null,
              validade: null,
              situacao: null,
              arquivados: null,
              q: null,
              lote: null,
              tipo: null,
              local: null,
              secao: null,
            });
          }}
        />
      )}
      {data && tab === 'visao' && (
        <OverviewTab
          overview={data}
          kind={kind}
          status={status}
          q={q}
          locationId={locationId}
          query={query}
          setUrl={setUrl}
        />
      )}
      {data && tab === 'lotes' && (
        <LotsTab
          today={data.today}
          locations={data.locations}
          atHome={atHome}
          params={params}
          query={query}
          setUrl={setUrl}
        />
      )}
      {tab === 'pedidos' && <OrdersTab atHome={atHome} params={params} query={query} setUrl={setUrl} />}
      {tab === 'sugestoes' && <SuggestionsTab atHome={atHome} timeZone={data?.timeZone} query={query} />}
      {tab === 'fornecedores' && (
        <SuppliersTab atHome={atHome} params={params} query={query} setUrl={setUrl} />
      )}
      {tab === 'produtos' && <ProductsTab atHome={atHome} params={params} query={query} setUrl={setUrl} />}
      {data && tab === 'alertas' && (
        <AlertsTab
          today={data.today}
          timeZone={data.timeZone}
          atHome={atHome}
          params={params}
          query={query}
          setUrl={setUrl}
          onChanged={overview.reload}
        />
      )}
    </div>
  );
}
