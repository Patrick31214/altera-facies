'use client';

import { Button, Card, DataTable, EmptyState, Icon, MetricRow, Pill, Skeleton } from '@af/ui';
import { Warning } from '@af/ui/icons';
import { useEffect } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { marginTone, money, percentBp } from './format';
import type { ProcedureEconomics } from './types';
import { periodQuery } from './url';

type Row = Omit<ProcedureEconomics, 'amounts'> & { a: ProcedureEconomics['amounts'][number] };

/**
 * /financeiro/custos: what each procedure really costs per session — products by lot (lot cost ×
 * quantity applied), the professional's and the room's time at their hourly cost, and payment fees —
 * against its revenue, with the margin. Gaps in the data (no hourly cost, lots without cost,
 * applications without lot) are shown with the place to fix them. `?procedimento=` opens on a row.
 */
export function CostsView() {
  const { t, locale, can } = useApp();
  const { call } = useApi();
  const view = useFinanceView();
  const focus = view.params.get('procedimento');
  const query = periodQuery(view.period);
  const { data, error } = useFinanceLoad('/financeiro/custos', () => call((api) => api.GET('/finance/costs', { params: { query } })), [JSON.stringify(query), view.selection.clinicId]);
  const rows: Row[] = (data?.procedures ?? []).flatMap(({ amounts, ...p }) => amounts.map((a) => ({ ...p, a })));
  const missingRates = (data?.procedures ?? []).reduce((n, p) => n + Math.max(p.missingProfessionalRate, p.missingRoomRate), 0);
  useEffect(() => {
    if (data && focus) document.getElementById(`proc-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [data, focus]);
  return (
    <FinanceFrame section="custos" exportKind="costs">
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={240} />}
      {missingRates > 0 && (
        <div className="fin-notice" role="status">
          <Icon icon={Warning} />
          <span>{t('finance.costs.missingRates', { count: missingRates })}</span>
          {can('finance.settings.manage') && (
            <Button size="sm" variant="ghost" href={`/financeiro/configuracoes?secao=custos-hora`}>
              {t('finance.costs.setRates')}
            </Button>
          )}
        </div>
      )}
      {data?.totals.map((tot) => (
        <Card key={tot.currency} eyebrow={t('finance.costs.totals', { currency: tot.currency })}>
          <div className="fin-metrics fin-metrics--grid">
            <MetricRow label={t('finance.costs.revenue')} value={money(tot.revenue, tot.currency, locale)} />
            <MetricRow label={t('finance.costs.products')} value={money(tot.productCost, tot.currency, locale)} />
            <MetricRow label={t('finance.costs.time')} value={money(tot.professionalTime + tot.roomTime, tot.currency, locale)} note={t('finance.costs.timeSplit', { pro: money(tot.professionalTime, tot.currency, locale), room: money(tot.roomTime, tot.currency, locale) })} />
            <MetricRow label={t('finance.costs.fees')} value={money(tot.fees, tot.currency, locale)} />
            <MetricRow label={t('finance.costs.margin')} value={money(tot.margin, tot.currency, locale)} note={percentBp(tot.marginBp, locale)} noteTone={marginTone(tot.marginBp, null) === 'danger' ? 'danger' : 'muted'} />
          </div>
        </Card>
      ))}
      {data && (
        <Card eyebrow={t('finance.costs.byProcedure')} padding="none">
          <DataTable
            caption={t('finance.costs.byProcedure')}
            rows={rows}
            rowKey={(r) => `${r.procedureId ?? 'none'}|${r.a.currency}`}
            activeRowKey={focus ? rows.find((r) => r.procedureId === focus) && `${focus}|${rows.find((r) => r.procedureId === focus)!.a.currency}` : undefined}
            getRowHref={can('finance.pricing.read') ? (r) => (r.procedureId ? `/financeiro/precos?procedimento=${r.procedureId}` : '/financeiro/precos') : undefined}
            primaryColumn="name"
            empty={<EmptyState size="compact" title={t('finance.costs.empty')} description={t('finance.costs.emptyHint')} />}
            columns={[
              {
                key: 'name',
                header: t('finance.col.procedure'),
                cell: (r) => (
                  <span id={r.procedureId ? `proc-${r.procedureId}` : undefined} className="fin-cell-name">
                    {r.name ?? (r.procedureId ? t('finance.procedure.unnamed') : t('finance.revenue.unattributedProcedure'))}
                    {(r.missingCostApplications > 0 || r.untrackedApplications > 0) && (
                      <Pill size="sm" tone="warn">
                        {r.missingCostApplications > 0 ? t('finance.costs.lotsWithoutCost', { count: r.missingCostApplications }) : t('finance.costs.untracked', { count: r.untrackedApplications })}
                      </Pill>
                    )}
                  </span>
                ),
              },
              { key: 'sessions', header: t('finance.costs.sessions'), numeric: true, hideOnMobile: true, cell: (r) => String(r.sessions) },
              { key: 'perSession', header: t('finance.costs.perSession'), numeric: true, cell: (r) => money(r.a.costPerSession, r.a.currency, locale) },
              { key: 'price', header: t('finance.costs.price'), numeric: true, hideOnMobile: true, cell: (r) => (r.currentPrice && r.currentPrice.currency === r.a.currency ? money(r.currentPrice.amountCents, r.a.currency, locale) : '—') },
              { key: 'products', header: t('finance.costs.products'), numeric: true, hideOnMobile: true, cell: (r) => money(r.a.productCost, r.a.currency, locale) },
              { key: 'time', header: t('finance.costs.time'), numeric: true, hideOnMobile: true, cell: (r) => money(r.a.professionalTime + r.a.roomTime, r.a.currency, locale) },
              { key: 'fees', header: t('finance.costs.fees'), numeric: true, hideOnMobile: true, cell: (r) => money(r.a.fees, r.a.currency, locale) },
              { key: 'revenue', header: t('finance.costs.revenue'), numeric: true, hideOnMobile: true, cell: (r) => money(r.a.revenue, r.a.currency, locale) },
              {
                key: 'margin',
                header: t('finance.costs.margin'),
                numeric: true,
                cell: (r) => (
                  <span className="fin-margin" data-tone={marginTone(r.a.marginBp, null)}>
                    {percentBp(r.a.marginBp, locale)}
                  </span>
                ),
              },
            ]}
          />
        </Card>
      )}
    </FinanceFrame>
  );
}
