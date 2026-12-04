'use client';

import { Button, DataTable, EmptyState, Pill, Select, useToast } from '@af/ui';
import { useState } from 'react';
import type { TFunction } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { failure } from './errors';
import { calendarDate, instant, quantity } from './format';
import { usePaged } from './hooks';
import { ALERT_FILTERS, parseAlertFilter, withQuery, type Alert, type AlertFilterSlug } from './types';

const SEVERITY = { info: 'neutral', attention: 'warn', urgent: 'err' } as const;
const STATUS = { open: 'err', acknowledged: 'warn', resolved: 'ok' } as const;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

/** What an alert says, from the figures it was opened with. */
export function alertText(a: Alert, t: TFunction, locale: string): string {
  const d = a.data;
  switch (a.kind) {
    case 'expiring':
      return t('stock.alert.text.expiring', {
        product: str(d.productName),
        lot: str(d.lotCode),
        date: d.expiresOn ? calendarDate(str(d.expiresOn), locale) : '—',
        days: a.thresholdDays ?? num(d.daysToExpiry),
      });
    case 'expired':
      return t('stock.alert.text.expired', {
        product: str(d.productName),
        lot: str(d.lotCode),
        date: d.expiresOn ? calendarDate(str(d.expiresOn), locale) : '—',
      });
    case 'below_minimum':
      return d.locationName
        ? t('stock.alert.text.belowMinimumAt', {
            product: str(d.productName),
            location: str(d.locationName),
            packages: quantity(num(d.usablePackages), locale, 2),
            min: num(d.minPackages),
          })
        : t('stock.alert.text.belowMinimum', {
            product: str(d.productName),
            packages: quantity(num(d.usablePackages), locale, 2),
            min: num(d.minPackages),
          });
    case 'hyaluronidase_low':
      return d.state === 'missing'
        ? t('stock.alert.text.hyaluronidaseMissing')
        : t('stock.alert.text.hyaluronidaseLow', {
            packages: quantity(num(d.usablePackages), locale, 2),
            min: num(d.minPackages),
          });
  }
}

/** Stock alerts of the unit (expiry, minimums, hyaluronidase), with "assume" for those who handle them. */
export function AlertsTab({
  timeZone,
  atHome,
  params,
  query,
  setUrl,
  onChanged,
}: {
  today: string;
  timeZone: string;
  atHome: boolean;
  params: URLSearchParams;
  query: string;
  setUrl: (next: Record<string, string | null>) => void;
  onChanged: () => void;
}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const filter = parseAlertFilter(params.get('situacao'));
  const list = usePaged<Alert>(filter, atHome, (cursor) =>
    call((api) =>
      api.GET('/stock/alerts', {
        params: { query: { limit: 50, status: ALERT_FILTERS[filter], ...(cursor ? { cursor } : {}) } },
      }),
    ),
  );
  const acknowledge = async (a: Alert) => {
    setBusy(a.id);
    try {
      await call((api) =>
        api.POST('/stock/alerts/{alertId}/acknowledge', { params: { path: { alertId: a.id } }, body: {} }),
      );
      toast.success(t('stock.alert.acknowledged'));
      list.reload();
      onChanged();
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="stock-section" aria-label={t('stock.tab.alertas')}>
      <div className="stock-toolbar">
        <Select
          size="sm"
          aria-label={t('stock.alert.filter')}
          value={filter}
          onValueChange={(v) => setUrl({ situacao: v === 'ativos' ? null : v })}
          options={(Object.keys(ALERT_FILTERS) as AlertFilterSlug[]).map((f) => ({
            value: f,
            label: t(`stock.alert.filter.${f}`),
          }))}
        />
      </div>
      <DataTable
        caption={t('stock.tab.alertas')}
        rows={list.rows ?? []}
        loading={list.rows === null && !list.failed}
        rowKey={(a) => a.id}
        getRowHref={(a) => withQuery(a.href, a.href.includes('?') ? '' : query)}
        nextCursor={list.cursor}
        onLoadMore={() => void list.more()}
        loadingMore={list.loadingMore}
        empty={
          <EmptyState size="compact" title={list.failed ? t('stock.loadFailed') : t('stock.alert.empty')} />
        }
        columns={[
          {
            key: 'alert',
            header: t('stock.col.alert'),
            cell: (a) => (
              <span className="stock-cell">
                <span className="stock-pills">
                  <Pill size="sm" tone={SEVERITY[a.severity]} dot>
                    {t(`stock.alert.kind.${a.kind}`)}
                  </Pill>
                </span>
                <span>{alertText(a, t, locale)}</span>
              </span>
            ),
          },
          {
            key: 'opened',
            header: t('stock.col.openedAt'),
            hideOnMobile: true,
            cell: (a) => (
              <span className="stock-cell">
                <span>{instant(a.openedAt, locale, timeZone)}</span>
                {a.escalationLevel > 0 && (
                  <span className="small stock-bad">
                    {t('stock.alert.escalated', { n: a.escalationLevel })}
                  </span>
                )}
              </span>
            ),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            cell: (a) => (
              <span className="stock-cell">
                <Pill size="sm" tone={STATUS[a.status]}>
                  {t(`stock.alert.status.${a.status}`)}
                </Pill>
                {a.acknowledgedBy && <span className="small muted">{a.acknowledgedBy.name}</span>}
                {a.resolution && (
                  <span className="small muted">{t(`stock.alert.resolution.${a.resolution}`)}</span>
                )}
              </span>
            ),
          },
          {
            key: 'action',
            header: <span className="visually-hidden">{t('stock.col.action')}</span>,
            cell: (a) =>
              a.status === 'open' && can('stock.alert.manage') ? (
                <Button
                  size="sm"
                  variant={a.severity === 'urgent' ? 'danger' : 'ghost'}
                  loading={busy === a.id}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void acknowledge(a);
                  }}
                >
                  {t('stock.alert.acknowledge')}
                </Button>
              ) : null,
          },
        ]}
      />
    </section>
  );
}
