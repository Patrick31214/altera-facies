'use client';

import { AreaChart, Card, DataTable, EmptyState, MetricRow, Skeleton } from '@af/ui';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { bucketLabel, money } from './format';
import type { RevenueGroup } from './types';
import { periodQuery } from './url';

/**
 * /financeiro/receitas: revenue of the period on a cash basis — received minus refunds, with the
 * payment fees apart — by unit, professional and procedure, per currency. The chart has the same
 * numbers as a table for screen readers (inside AreaChart) and the tables below.
 */
export function RevenueView() {
  const { t, locale } = useApp();
  const { call } = useApi();
  const view = useFinanceView();
  const query = periodQuery(view.period);
  const { data, error } = useFinanceLoad('/financeiro/receitas', () => call((api) => api.GET('/finance/revenue', { params: { query } })), [JSON.stringify(query), view.selection.clinicId]);
  return (
    <FinanceFrame section="receitas" exportKind="revenue">
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={240} />}
      {data && data.totals.length === 0 && <EmptyState size="compact" title={t('finance.revenue.empty')} />}
      {data?.totals.map((tot) => (
        <Card key={tot.currency} eyebrow={t('finance.revenue.title', { currency: tot.currency })}>
          <div className="fin-split">
            <AreaChart
              title={t('finance.revenue.chart', { currency: tot.currency })}
              data={data.series.filter((s) => s.currency === tot.currency).map((s) => ({ label: bucketLabel(s.bucket, data.period.granularity, locale), value: s.net }))}
              formatValue={(v) => money(v, tot.currency, locale)}
            />
            <div className="fin-metrics">
              <MetricRow label={t('finance.revenue.gross')} value={money(tot.gross, tot.currency, locale)} />
              <MetricRow label={t('finance.revenue.refunds')} value={money(-tot.refunds, tot.currency, locale)} />
              <MetricRow label={t('finance.revenue.net')} value={money(tot.net, tot.currency, locale)} />
              <MetricRow label={t('finance.revenue.fees')} value={money(-tot.fees, tot.currency, locale)} />
              <MetricRow label={t('finance.revenue.netAfterFees')} value={money(tot.netAfterFees, tot.currency, locale)} />
              <MetricRow label={t('finance.revenue.charges')} value={String(tot.charges)} />
            </div>
          </div>
        </Card>
      ))}
      {data && data.totals.length > 0 && (
        <>
          <GroupTable rows={data.byProcedure} title={t('finance.revenue.byProcedure')} none={t('finance.revenue.unattributedProcedure')} />
          <GroupTable rows={data.byProfessional} title={t('finance.revenue.byProfessional')} none={t('finance.revenue.unattributedProfessional')} />
          {data.period.allUnits && <GroupTable rows={data.byUnit} title={t('finance.revenue.byUnit')} none={t('finance.revenue.organizationLevel')} />}
        </>
      )}
    </FinanceFrame>
  );
}

function GroupTable({ rows, title, none }: { rows: RevenueGroup[]; title: string; none: string }) {
  const { t, locale } = useApp();
  return (
    <Card eyebrow={title} padding="none">
      <DataTable
        caption={title}
        rows={rows}
        rowKey={(r) => `${r.id ?? 'none'}|${r.currency}`}
        primaryColumn="name"
        columns={[
          { key: 'name', header: t('finance.col.name'), cell: (r) => r.name ?? (r.id ? t('finance.procedure.unnamed') : none) },
          { key: 'gross', header: t('finance.revenue.gross'), numeric: true, hideOnMobile: true, cell: (r) => money(r.gross, r.currency, locale) },
          { key: 'refunds', header: t('finance.revenue.refunds'), numeric: true, hideOnMobile: true, cell: (r) => money(r.refunds, r.currency, locale) },
          { key: 'fees', header: t('finance.revenue.fees'), numeric: true, hideOnMobile: true, cell: (r) => money(r.fees, r.currency, locale) },
          { key: 'net', header: t('finance.revenue.net'), numeric: true, cell: (r) => money(r.net, r.currency, locale) },
        ]}
      />
    </Card>
  );
}
