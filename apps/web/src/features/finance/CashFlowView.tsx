'use client';

import { AreaChart, Button, Card, DataTable, EmptyState, MetricRow, Skeleton } from '@af/ui';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { bucketLabel, money } from './format';
import type { CashFlowReport } from './types';
import { periodQuery, withCarried } from './url';

type Bucket = CashFlowReport['buckets'][number];

/**
 * /financeiro/fluxo-de-caixa: money in and out per bucket and per currency — received and paid
 * (realised), expected (open charges by due day, open expenses, card instalments when the clinic
 * settles by instalment) and the running balance of the period. Overdue amounts link to the exact
 * list to act on.
 */
export function CashFlowView() {
  const { t, locale, can } = useApp();
  const { call } = useApi();
  const view = useFinanceView();
  const query = periodQuery(view.period);
  const { data, error } = useFinanceLoad('/financeiro/fluxo-de-caixa', () => call((api) => api.GET('/finance/cash-flow', { params: { query } })), [JSON.stringify(query), view.selection.clinicId]);
  return (
    <FinanceFrame section="fluxo-de-caixa" exportKind="cashflow">
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={240} />}
      {data && (
        <p className="muted small fin-note">
          {t(data.cardSettlement === 'per_installment' ? 'finance.cashflow.cardPerInstallment' : 'finance.cashflow.cardUpfront')}{' '}
          {can('finance.settings.manage') && (
            <Button size="sm" variant="quiet" href={withCarried('/financeiro/configuracoes?secao=liquidacao', view.carried)}>
              {t('finance.cashflow.changeSettlement')}
            </Button>
          )}
        </p>
      )}
      {data && data.totals.length === 0 && <EmptyState size="compact" title={t('finance.cashflow.empty')} />}
      {data?.totals.map((tot) => {
        const rows = data.buckets.filter((b) => b.currency === tot.currency);
        return (
          <Card key={tot.currency} eyebrow={t('finance.cashflow.title', { currency: tot.currency })}>
            <div className="fin-split">
              <AreaChart
                title={t('finance.cashflow.chart', { currency: tot.currency })}
                data={rows.map((b) => ({ label: bucketLabel(b.bucket, data.period.granularity, locale), value: b.balance }))}
                formatValue={(v) => money(v, tot.currency, locale)}
              />
              <div className="fin-metrics">
                <MetricRow label={t('finance.cashflow.received')} value={money(tot.received, tot.currency, locale)} />
                <MetricRow label={t('finance.cashflow.expectedIn')} value={money(tot.expectedIn, tot.currency, locale)} />
                <MetricRow label={t('finance.cashflow.paidOut')} value={money(-tot.paidOut, tot.currency, locale)} />
                <MetricRow label={t('finance.cashflow.expectedOut')} value={money(-tot.expectedOut, tot.currency, locale)} />
                <MetricRow label={t('finance.cashflow.net')} value={money(tot.net, tot.currency, locale)} noteTone={tot.net < 0 ? 'danger' : 'muted'} note={tot.net < 0 ? t('finance.cashflow.negative') : undefined} />
              </div>
            </div>
            {(tot.overdueIn > 0 || tot.overdueOut > 0) && (
              <ul className="fin-links">
                {tot.overdueIn > 0 && can('finance.receivable.read') && (
                  <li>
                    <Button size="sm" variant="ghost" href={withCarried('/financeiro/recebiveis?atraso=0', view.carried)}>
                      {t('finance.cashflow.overdueIn', { amount: money(tot.overdueIn, tot.currency, locale) })}
                    </Button>
                  </li>
                )}
                {tot.overdueOut > 0 && can('finance.expense.read') && (
                  <li>
                    <Button size="sm" variant="ghost" href={withCarried('/financeiro/despesas?situacao=vencidas', view.carried)}>
                      {t('finance.cashflow.overdueOut', { amount: money(tot.overdueOut, tot.currency, locale) })}
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </Card>
        );
      })}
      {data && data.buckets.length > 0 && (
        <Card eyebrow={t('finance.cashflow.byBucket')} padding="none">
          <DataTable<Bucket>
            caption={t('finance.cashflow.byBucket')}
            rows={data.buckets}
            rowKey={(b) => `${b.bucket}|${b.currency}`}
            density="compact"
            columns={[
              { key: 'bucket', header: t('finance.col.period'), cell: (b) => `${bucketLabel(b.bucket, data.period.granularity, locale)}${data.totals.length > 1 ? ` · ${b.currency}` : ''}` },
              { key: 'received', header: t('finance.cashflow.received'), numeric: true, hideOnMobile: true, cell: (b) => money(b.received, b.currency, locale) },
              { key: 'expectedIn', header: t('finance.cashflow.expectedIn'), numeric: true, hideOnMobile: true, cell: (b) => money(b.expectedIn, b.currency, locale) },
              { key: 'paidOut', header: t('finance.cashflow.paidOut'), numeric: true, hideOnMobile: true, cell: (b) => money(-b.paidOut, b.currency, locale) },
              { key: 'expectedOut', header: t('finance.cashflow.expectedOut'), numeric: true, hideOnMobile: true, cell: (b) => money(-b.expectedOut, b.currency, locale) },
              { key: 'net', header: t('finance.cashflow.net'), numeric: true, cell: (b) => money(b.net, b.currency, locale) },
              { key: 'balance', header: t('finance.cashflow.balance'), numeric: true, cell: (b) => money(b.balance, b.currency, locale) },
            ]}
          />
        </Card>
      )}
    </FinanceFrame>
  );
}
