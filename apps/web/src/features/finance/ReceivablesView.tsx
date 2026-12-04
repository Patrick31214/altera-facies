'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Pill, SegmentedControl, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { day, money } from './format';
import type { Receivable, ReceivablesPage } from './types';
import { AGEING_ORDER, bucketParam, receivableFilters, withCarried } from './url';

const BUCKET_TONE = { current: 'line', d1_30: 'warn', d31_60: 'warn', d61_90: 'err', d90_plus: 'err' } as const;

/**
 * /financeiro/recebiveis: what patients still owe, by age (a vencer, 1–30, 31–60, 61–90, 90+ days)
 * per currency, filtered in the URL (`?faixa=`, `?atraso=`, `?situacao=baixados`). Each charge opens
 * its sheet; "Dar baixa" records a payment received outside the platform or a write-off, with a
 * reason, and can be undone (soft, audited) and restored.
 */
export function ReceivablesView() {
  const { t, locale, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const view = useFinanceView();
  const filters = receivableFilters(view.params);
  const allUnits = view.period.allUnits ? ('true' as const) : undefined;
  const query = {
    state: filters.state,
    ...(filters.bucket ? { bucket: filters.bucket } : {}),
    ...(filters.overdueDays !== null ? { overdueDays: filters.overdueDays } : {}),
    ...(filters.patientId ? { patientId: filters.patientId } : {}),
    ...(allUnits ? { allUnits } : {}),
  };
  const fetchPage = (cursor?: string) => call((api) => api.GET('/finance/receivables', { params: { query: { ...query, ...(cursor ? { cursor } : {}) } } }));
  const { data, error, reload } = useFinanceLoad('/financeiro/recebiveis', () => fetchPage(), [JSON.stringify(query), view.selection.clinicId]);
  const [more, setMore] = useState<{ key: string; items: Receivable[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reopen, setReopen] = useState<Receivable | null>(null);
  const [undone, setUndone] = useState<{ resolutionId: string; description: string } | null>(null);
  const pageKey = data ? `${JSON.stringify(query)}|${data.items[0]?.chargeId ?? ''}|${data.nextCursor ?? ''}` : '';
  const extra = more && more.key === pageKey ? more : null;
  const items = [...(data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : (data?.nextCursor ?? null);
  const canResolve = can('finance.receivable.resolve');
  const resolved = filters.state === 'resolved';

  const loadMore = async (cursor: string | null) => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page: ReceivablesPage = await fetchPage(cursor);
      setMore({ key: pageKey, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setLoadingMore(false);
    }
  };

  const restore = async () => {
    if (!undone) return;
    try {
      await call((api) => api.POST('/finance/receivables/resolutions/{resolutionId}/restore', { params: { path: { resolutionId: undone.resolutionId } }, body: allUnits ? { allUnits } : {} }));
      setUndone(null);
      toast.success();
      await reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    }
  };

  const filterHref = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(view.params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    return `/financeiro/recebiveis${qs ? `?${qs}` : ''}`;
  };

  return (
    <FinanceFrame section="recebiveis" exportKind="receivables" showPeriod={false} subtitle={data ? t('finance.receivables.asOf', { date: day(data.today, locale, true) }) : undefined}>
      <div className="fin-filters">
        <SegmentedControl<'open' | 'resolved'>
          size="sm"
          aria-label={t('finance.receivables.state')}
          value={filters.state}
          onValueChange={(v) => view.set({ situacao: v === 'resolved' ? 'baixados' : null, faixa: null, atraso: null })}
          options={[
            { value: 'open', label: t('finance.receivables.open') },
            { value: 'resolved', label: t('finance.receivables.resolved') },
          ]}
        />
        {view.multiUnit && (
          <SegmentedControl<'unit' | 'all'>
            size="sm"
            aria-label={t('finance.units.label')}
            value={view.period.allUnits ? 'all' : 'unit'}
            onValueChange={(v) => view.set({ unidades: v === 'all' ? 'todas' : null })}
            options={[
              { value: 'unit', label: t('finance.units.this') },
              { value: 'all', label: t('finance.units.all') },
            ]}
          />
        )}
        {(filters.bucket || filters.overdueDays !== null || filters.patientId) && (
          <Pill tone="ink">
            {filters.bucket ? t(`finance.ageing.${filters.bucket}` as MessageKey) : filters.overdueDays !== null ? t('finance.receivables.overdueMore', { days: filters.overdueDays }) : t('finance.receivables.onePatient')}{' '}
            <Link href={filterHref({ faixa: null, atraso: null, paciente: null })} scroll={false} className="fin-clear">
              {t('finance.receivables.clearFilter')}
            </Link>
          </Pill>
        )}
      </div>
      {undone && (
        <div className="fin-notice" role="status">
          <span>{t('finance.receivables.reopened', { description: undone.description })}</span>
          <Button size="sm" variant="ghost" onClick={() => void restore()}>
            {t('finance.receivables.restoreResolution')}
          </Button>
        </div>
      )}
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={200} />}
      {data && !resolved && data.ageing.length > 0 && (
        <section className="fin-ageing" aria-label={t('finance.receivables.ageing')}>
          {data.ageing.map((a) => (
            <Card key={a.currency} eyebrow={t('finance.receivables.ageingOf', { currency: a.currency, count: a.count })} padding="sm">
              <ul className="fin-ageing__list">
                {AGEING_ORDER.map((b) => (
                  <li key={b}>
                    <Link href={filterHref({ faixa: filters.bucket === b ? null : bucketParam(b), atraso: null })} scroll={false} className="fin-ageing__item" data-bucket={b} aria-current={filters.bucket === b ? 'true' : undefined}>
                      <span>{t(`finance.ageing.${b}` as MessageKey)}</span>
                      <strong>{money(a[b], a.currency, locale)}</strong>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {data.cardScheduled.length > 0 && (
            <Card eyebrow={t('finance.receivables.cardScheduled')} padding="sm">
              <p className="fin-currencies">
                {data.cardScheduled.map((c) => (
                  <span key={c.currency}>{money(c.cents, c.currency, locale)}</span>
                ))}
              </p>
              <p className="muted small">{t('finance.receivables.cardScheduledHint')}</p>
            </Card>
          )}
        </section>
      )}
      {data && (
        <Card padding="none" eyebrow={resolved ? t('finance.receivables.resolvedList') : t('finance.receivables.list')}>
          <DataTable<Receivable>
            caption={resolved ? t('finance.receivables.resolvedList') : t('finance.receivables.list')}
            rows={items}
            rowKey={(r) => r.resolution?.id ?? r.chargeId}
            getRowHref={(r) => r.href}
            primaryColumn="description"
            nextCursor={next}
            onLoadMore={(c) => void loadMore(c)}
            loadingMore={loadingMore}
            empty={<EmptyState size="compact" title={resolved ? t('finance.receivables.noneResolved') : t('finance.receivables.none')} />}
            columns={[
              {
                key: 'description',
                header: t('finance.col.charge'),
                cell: (r) => (
                  <span className="fin-cell-name">
                    {r.description}
                    {r.payerName && <span className="muted small"> · {r.payerName}</span>}
                  </span>
                ),
              },
              { key: 'due', header: t('finance.col.due'), hideOnMobile: true, cell: (r) => day(r.dueOn, locale, true) },
              {
                key: 'state',
                header: t('finance.col.situation'),
                cell: (r) =>
                  r.resolution ? (
                    <Pill size="sm" tone={r.resolution.kind === 'paid_outside' ? 'ok' : 'line'}>
                      {t(`finance.resolution.${r.resolution.kind}` as MessageKey)} · {day(r.resolution.settledOn, locale)}
                    </Pill>
                  ) : (
                    <Pill size="sm" tone={BUCKET_TONE[r.bucket]}>
                      {r.daysOverdue > 0 ? t('finance.receivables.daysOverdue', { days: r.daysOverdue }) : t('finance.ageing.current')}
                    </Pill>
                  ),
              },
              { key: 'amount', header: t('finance.col.amount'), numeric: true, cell: (r) => money(r.amountCents, r.currency, locale) },
              ...(canResolve
                ? [
                    {
                      key: 'act',
                      header: t('finance.col.actions'),
                      cell: (r: Receivable) =>
                        r.resolution ? (
                          <Button size="sm" variant="quiet" onClick={() => setReopen(r)}>
                            {t('finance.receivables.reopen')}
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" href={withCarried(`/financeiro/recebiveis/${r.chargeId}/baixa`, view.carried)}>
                            {t('finance.receivables.resolve')}
                          </Button>
                        ),
                    },
                  ]
                : []),
            ]}
          />
        </Card>
      )}
      <ReasonModal
        open={reopen !== null}
        onOpenChange={(o) => !o && setReopen(null)}
        title={t('finance.receivables.reopenTitle')}
        description={reopen ? t('finance.receivables.reopenBody', { description: reopen.description }) : undefined}
        confirmLabel={t('finance.receivables.reopen')}
        onConfirm={async (reason) => {
          const r = reopen;
          if (!r?.resolution) return;
          await call((api) => api.POST('/finance/receivables/resolutions/{resolutionId}/archive', { params: { path: { resolutionId: r.resolution!.id } }, body: { reason, ...(allUnits ? { allUnits } : {}) } }));
          setReopen(null);
          setUndone({ resolutionId: r.resolution.id, description: r.description });
          toast.success();
          await reload();
        }}
      />
    </FinanceFrame>
  );
}
