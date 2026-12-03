'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, MetricRow, Pill, Skeleton } from '@af/ui';
import { useEffect, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { day, money } from '../../finance/format';
import type { PatientFinance } from '../../finance/types';
import type { PanelProps } from '../PatientRecord';

type Charge = PatientFinance['charges'][number];

/**
 * Finance tab of the patient record: what the patient was charged, paid, had refunded, paid outside
 * the platform or had written off, and what is still open or overdue — per currency, never summed
 * across currencies — with every charge opening its sheet.
 */
export function FinancePanel({ patient }: PanelProps) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const allowed = can('finance.patient.read', { kind: 'any' });
  const [data, setData] = useState<PatientFinance | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    call((api) => api.GET('/finance/patients/{patientId}', { params: { path: { patientId: patient.id } } })).then(
      (d) => live && setData(d),
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 403) setDenied(true);
        else setError(e);
      },
    );
    return () => {
      live = false;
    };
  }, [allowed, call, patient.id]);

  if (!allowed || denied) return <EmptyState size="compact" title={t('patients.tab.financeiro')} description={t('finance.patient.noAccess')} />;
  if (error) return <ErrorText error={error} />;
  if (!data) return <Skeleton height={200} />;
  if (data.charges.length === 0) return <EmptyState size="compact" title={t('finance.patient.empty')} description={t('finance.patient.emptyHint')} />;

  return (
    <div className="patient-stack">
      {data.totals.map((x) => (
        <Card key={x.currency} eyebrow={t('finance.patient.totals', { currency: x.currency })}>
          <MetricRow label={t('finance.patient.charged')} value={money(x.charged, x.currency, locale)} />
          <MetricRow label={t('finance.patient.paid')} value={money(x.paid, x.currency, locale)} />
          {x.paidOutside > 0 && <MetricRow label={t('finance.patient.paidOutside')} value={money(x.paidOutside, x.currency, locale)} />}
          {x.refunded > 0 && <MetricRow label={t('finance.patient.refunded')} value={money(-x.refunded, x.currency, locale)} />}
          {x.writtenOff > 0 && <MetricRow label={t('finance.patient.writtenOff')} value={money(x.writtenOff, x.currency, locale)} />}
          <MetricRow label={t('finance.patient.open')} value={money(x.open, x.currency, locale)} note={x.overdue > 0 ? t('finance.patient.overdue', { amount: money(x.overdue, x.currency, locale) }) : undefined} noteTone={x.overdue > 0 ? 'danger' : 'muted'} />
        </Card>
      ))}
      <Card padding="none" eyebrow={t('finance.patient.charges')}>
        <DataTable<Charge>
          caption={t('finance.patient.charges')}
          rows={data.charges}
          rowKey={(c) => c.id}
          getRowHref={(c) => c.href}
          primaryColumn="description"
          columns={[
            { key: 'description', header: t('finance.col.charge'), cell: (c) => c.description },
            { key: 'date', header: t('finance.col.date'), hideOnMobile: true, cell: (c) => day((c.paidAt ?? c.createdAt).slice(0, 10), locale, true) },
            {
              key: 'state',
              header: t('finance.col.situation'),
              cell: (c) =>
                c.resolution ? (
                  <Pill size="sm" tone={c.resolution.kind === 'paid_outside' ? 'ok' : 'line'}>
                    {t(`finance.resolution.${c.resolution.kind}` as MessageKey)}
                  </Pill>
                ) : c.open ? (
                  <Pill size="sm" tone={c.daysOverdue > 0 ? 'err' : 'warn'}>
                    {c.daysOverdue > 0 ? t('finance.receivables.daysOverdue', { days: c.daysOverdue }) : t('finance.patient.dueOn', { date: day(c.dueOn, locale) })}
                  </Pill>
                ) : (
                  <Pill size="sm" tone={c.refundedCents > 0 ? 'line' : 'ok'}>
                    {c.refundedCents > 0 ? (c.refundedCents >= c.amountCents ? t('finance.patient.refundedFull') : t('finance.patient.refundedPart')) : t(c.paidAt ? 'finance.patient.paidState' : 'finance.patient.closed')}
                  </Pill>
                ),
            },
            { key: 'amount', header: t('finance.col.amount'), numeric: true, cell: (c) => money(c.amountCents, c.currency, locale) },
          ]}
        />
      </Card>
      {data.truncated && <p className="muted small">{t('finance.patient.truncated')}</p>}
      {can('finance.receivable.read') && data.totals.some((x) => x.open > 0) && (
        <div className="patient-actions-row">
          <Button size="sm" variant="ghost" href={`/financeiro/recebiveis?paciente=${patient.id}`}>
            {t('finance.patient.openReceivables')}
          </Button>
        </div>
      )}
    </div>
  );
}
