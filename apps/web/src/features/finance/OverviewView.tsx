'use client';

import { Card, EmptyState, Icon, KpiTile, Pill, Skeleton } from '@af/ui';
import { ArrowRight, Sparkle } from '@af/ui/icons';
import Link from 'next/link';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { money, moneyCompact, percentBp, signedPercentBp } from './format';
import { insightText } from './insight';
import type { Kpi } from './types';
import { periodQuery, withCarried } from './url';

/**
 * /financeiro: the indicators of the period per currency (revenue against the previous period,
 * margin, receivables, expenses) and the Finance AI findings — each a proposal that goes straight to
 * the exact place to act (law 13). Nothing here changes data.
 */
export function OverviewView() {
  const { t, locale } = useApp();
  const { call } = useApi();
  const view = useFinanceView();
  const query = periodQuery(view.period);
  const { data, error } = useFinanceLoad('/financeiro', () => call((api) => api.GET('/finance/overview', { params: { query } })), [JSON.stringify(query), view.selection.clinicId]);
  return (
    <FinanceFrame section="" exportKind="revenue">
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={140} />}
      {data && data.kpis.length === 0 && <EmptyState size="compact" title={t('finance.overview.empty')} description={t('finance.overview.emptyHint')} />}
      {data?.kpis.map((k) => <KpiRow key={k.currency} k={k} sections={data.sections} />)}
      {data && (
        <Card eyebrow={t('finance.insights.title')} icon={<Icon icon={Sparkle} />} count={data.insights.length || undefined} actions={<Pill size="sm">{t('finance.insights.proposals')}</Pill>}>
          {data.insights.length === 0 ? (
            <p className="muted small">{t('finance.insights.none')}</p>
          ) : (
            <ul className="fin-insights">
              {data.insights.map((i) => (
                <li key={i.id}>
                  <Link href={withCarried(i.href, view.carried)} className="fin-insight" data-severity={i.severity}>
                    <span className="fin-insight__text">{insightText(t, i, locale)}</span>
                    <Icon icon={ArrowRight} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </FinanceFrame>
  );
}

function KpiRow({ k, sections }: { k: Kpi; sections: { costs: boolean; receivables: boolean; expenses: boolean } }) {
  const { t, locale } = useApp();
  const change = k.revenueChangeBp;
  return (
    <section className="fin-kpis" aria-label={t('finance.kpi.currency', { currency: k.currency })}>
      <KpiTile
        size="lg"
        label={t('finance.kpi.revenue', { currency: k.currency })}
        value={moneyCompact(k.revenue, k.currency, locale)}
        caption={change === null ? t('finance.kpi.noPrevious') : t('finance.kpi.vsPrevious', { change: signedPercentBp(change, locale), previous: money(k.revenuePrevious, k.currency, locale) })}
        captionTone={change === null ? 'muted' : change >= 0 ? 'ok' : 'danger'}
        sparkline={k.series.length > 1 ? k.series : undefined}
        sparklineLabel={t('finance.kpi.revenueTrend')}
      />
      {sections.costs && (
        <KpiTile
          label={t('finance.kpi.margin')}
          value={percentBp(k.marginBp, locale)}
          caption={t('finance.kpi.marginCaption', { margin: money(k.margin ?? 0, k.currency, locale), cost: money(k.totalCost ?? 0, k.currency, locale) })}
          captionTone={k.marginBp !== null && k.marginBp < 0 ? 'danger' : 'muted'}
        />
      )}
      {sections.receivables && (
        <KpiTile
          label={t('finance.kpi.receivables')}
          value={moneyCompact(k.receivablesOpen ?? 0, k.currency, locale)}
          caption={(k.receivablesOverdue ?? 0) > 0 ? t('finance.kpi.overdue', { amount: money(k.receivablesOverdue ?? 0, k.currency, locale) }) : t('finance.kpi.noneOverdue')}
          captionTone={(k.receivablesOverdue ?? 0) > 0 ? 'warn' : 'muted'}
        />
      )}
      {sections.expenses && <KpiTile label={t('finance.kpi.expenses')} value={moneyCompact(k.expensesPaid ?? 0, k.currency, locale)} caption={t('finance.kpi.fees', { amount: money(k.fees, k.currency, locale) })} />}
    </section>
  );
}
