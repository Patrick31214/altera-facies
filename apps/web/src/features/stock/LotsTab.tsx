'use client';

import { DataTable, EmptyState, SearchField, SegmentedControl, Select } from '@af/ui';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ExpiryBadge, KindPill, LotStatusPill } from './Badges';
import { addDays, withUnit } from './format';
import { usePaged } from './hooks';
import { useSearchText } from './OverviewTab';
import {
  EXPIRY_FILTERS,
  HREF,
  PRODUCT_KINDS,
  parseExpiry,
  parseKind,
  parseUuid,
  withQuery,
  type Lot,
  type StockLocation,
} from './types';

const ALL = 'todos';
/** `?situacao=` of the lots tab → the API's lot status (default: lots with stock). */
const LOT_STATES = {
  'em-estoque': null,
  quarentena: 'quarantined',
  recolhidos: 'recalled',
  esgotados: 'depleted',
  descartados: 'discarded',
} as const;
type LotState = keyof typeof LOT_STATES;
const parseLotState = (v: string | null): LotState => (v && v in LOT_STATES ? (v as LotState) : 'em-estoque');

/** Lots by expiry (soonest first): expiry windows of 30/60/90 days and expired lots (blocked). */
export function LotsTab({
  today,
  locations,
  atHome,
  params,
  query,
  setUrl,
}: {
  today: string;
  locations: readonly StockLocation[];
  atHome: boolean;
  params: URLSearchParams;
  query: string;
  setUrl: (next: Record<string, string | null>) => void;
}) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const expiry = parseExpiry(params.get('validade'));
  const kind = parseKind(params.get('tipo'));
  const locationId = parseUuid(params.get('local'));
  const state = parseLotState(params.get('situacao'));
  const status = LOT_STATES[state];
  // `?lote=`: the start of a printed lot code (its own key, so the product search of the overview
  // does not carry over).
  const code = (params.get('lote') ?? '').slice(0, 80);
  const [text, setText] = useSearchText(code, setUrl, 'lote');
  const list = usePaged<Lot>(`${today}|${expiry}|${kind}|${locationId}|${state}|${code}`, atHome, (cursor) =>
    call((api) =>
      api.GET('/stock/lots', {
        params: {
          query: {
            limit: 50,
            ...(cursor ? { cursor } : {}),
            ...(kind ? { productKind: kind } : {}),
            ...(locationId ? { locationId } : {}),
            ...(code.trim() ? { code: code.trim() } : {}),
            ...(expiry === 'vencidos'
              ? { expired: true }
              : expiry
                ? { usable: true, expiringBefore: addDays(today, Number(expiry)) }
                : status
                  ? { status }
                  : { inStock: true }),
          },
        },
      }),
    ),
  );

  return (
    <section className="stock-section" aria-label={t('stock.tab.lotes')}>
      <div className="stock-toolbar">
        <SearchField
          className="stock-toolbar__search"
          value={text}
          onValueChange={setText}
          onSearch={(v) => setUrl({ lote: v.trim() || null })}
          placeholder={t('stock.search.lot')}
          aria-label={t('stock.search.lot')}
        />
        <SegmentedControl
          size="sm"
          aria-label={t('stock.filter.expiry')}
          options={[
            { value: ALL, label: t('stock.filter.allExpiry') },
            ...[
              ...EXPIRY_FILTERS.slice(0, 3),
              ...(expiry && !(EXPIRY_FILTERS as readonly string[]).includes(expiry) ? [expiry] : []),
              'vencidos',
            ]
              .sort((a, b) => (a === 'vencidos' ? 1 : b === 'vencidos' ? -1 : Number(a) - Number(b)))
              .map((e) => ({
                value: e,
                label:
                  e === 'vencidos'
                    ? t('stock.filter.expired')
                    : t('stock.filter.withinDays', { n: Number(e) }),
              })),
          ]}
          value={expiry ?? ALL}
          onValueChange={(v) => setUrl({ validade: v === ALL ? null : v, situacao: null })}
        />
        {!expiry && (
          <Select
            size="sm"
            aria-label={t('stock.filter.lotState')}
            value={state}
            onValueChange={(v) => setUrl({ situacao: v === 'em-estoque' ? null : v })}
            options={(Object.keys(LOT_STATES) as LotState[]).map((s) => ({
              value: s,
              label: t(`stock.lotState.${s}`),
            }))}
          />
        )}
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
        {locations.length > 0 && (
          <Select
            size="sm"
            aria-label={t('stock.filter.location')}
            value={locationId ?? ALL}
            onValueChange={(v) => setUrl({ local: v === ALL ? null : v })}
            options={[
              { value: ALL, label: t('stock.filter.allLocations') },
              ...locations.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
        )}
      </div>
      {expiry === 'vencidos' && <p className="small stock-note">{t('stock.lots.expiredNote')}</p>}
      <DataTable
        caption={t('stock.tab.lotes')}
        rows={list.rows ?? []}
        loading={list.rows === null && !list.failed}
        rowKey={(l) => l.id}
        getRowHref={(l) => withQuery(HREF.lot(l.id), query)}
        nextCursor={list.cursor}
        onLoadMore={() => void list.more()}
        loadingMore={list.loadingMore}
        empty={
          <EmptyState
            size="compact"
            title={
              list.failed
                ? t('stock.loadFailed')
                : expiry === 'vencidos'
                  ? t('stock.lots.noExpired')
                  : expiry
                    ? t('stock.lots.noExpiring')
                    : t('stock.lots.empty')
            }
          />
        }
        columns={[
          {
            key: 'lot',
            header: t('stock.col.lot'),
            cell: (l) => (
              <span className="stock-cell">
                <strong>{l.code}</strong>
                <span className="small">{l.productName}</span>
              </span>
            ),
          },
          {
            key: 'kind',
            header: t('stock.col.kind'),
            hideOnMobile: true,
            cell: (l) => <KindPill kind={l.productKind} />,
          },
          {
            key: 'remaining',
            header: t('stock.col.remaining'),
            numeric: true,
            cell: (l) => (
              <span className="stock-cell">
                <span>{withUnit(t, l.remaining.value, l.remaining.unit, locale)}</span>
                <span className="small muted">{t('stock.sealed', { n: l.packages })}</span>
              </span>
            ),
          },
          {
            key: 'location',
            header: t('stock.col.location'),
            hideOnMobile: true,
            cell: (l) => l.location ?? <span className="muted small">{t('stock.location.none')}</span>,
          },
          {
            key: 'expiry',
            header: t('stock.col.expiry'),
            cell: (l) => <ExpiryBadge expiresOn={l.expiresOn} today={today} />,
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            hideOnMobile: true,
            cell: (l) => <LotStatusPill status={l.status} expired={l.expired} />,
          },
        ]}
      />
    </section>
  );
}
