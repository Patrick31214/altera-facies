'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, Pill, SegmentedControl, Skeleton, useToast } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ErrorText } from '@/components/ErrorText';
import { useFinanceLoad, useFinanceView } from './FinanceFrame';
import { day, money } from './format';
import type { Rate } from './types';
import { withCarried } from './url';

/** The hourly cost of professionals and rooms per unit (`?secao=custos-hora`), below the settings form. */
export function RatesCard() {
  const { t, locale, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const view = useFinanceView();
  const archived = view.params.get('custos') === 'arquivados';
  const allUnits = view.period.allUnits ? ('true' as const) : undefined;
  const query = { ...(allUnits ? { allUnits } : {}), ...(archived ? { archived: 'true' as const } : {}) };
  const { data, error, reload } = useFinanceLoad('/financeiro/configuracoes', () => call((api) => api.GET('/finance/rates', { params: { query } })), [JSON.stringify(query), view.selection.clinicId]);
  const [busy, setBusy] = useState<string | null>(null);
  const manage = can('finance.settings.manage');
  if (!can('finance.settings.read')) return null;

  const restore = async (r: Rate) => {
    setBusy(r.id);
    try {
      await call((api) => api.POST('/finance/rates/{rateId}/restore', { params: { path: { rateId: r.id } }, body: allUnits ? { allUnits } : {} }));
      toast.success();
      await reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section id="fin-custos-hora" aria-labelledby="fin-rates-title">
      <Card
        eyebrow={<span id="fin-rates-title">{t('finance.rates.title')}</span>}
        padding="none"
        actions={
          manage && !archived ? (
            <Button size="sm" href={withCarried('/financeiro/configuracoes/custos-hora/novo', view.carried)} leadingIcon={<Icon icon={Plus} />}>
              {t('finance.rates.new')}
            </Button>
          ) : undefined
        }
      >
        <div className="fin-filters fin-filters--inset">
          <p className="muted small">{t('finance.rates.hint')}</p>
          <SegmentedControl<'active' | 'archived'>
            size="sm"
            aria-label={t('finance.rates.show')}
            value={archived ? 'archived' : 'active'}
            onValueChange={(v) => view.set({ custos: v === 'archived' ? 'arquivados' : null, secao: 'custos-hora' })}
            options={[
              { value: 'active', label: t('finance.rates.active') },
              { value: 'archived', label: t('finance.rates.archived') },
            ]}
          />
          {view.multiUnit && (
            <SegmentedControl<'unit' | 'all'>
              size="sm"
              aria-label={t('finance.units.label')}
              value={view.period.allUnits ? 'all' : 'unit'}
              onValueChange={(v) => view.set({ unidades: v === 'all' ? 'todas' : null, secao: 'custos-hora' })}
              options={[
                { value: 'unit', label: t('finance.units.this') },
                { value: 'all', label: t('finance.units.all') },
              ]}
            />
          )}
        </div>
        {error ? <ErrorText error={error} /> : null}
        {!data && !error && <Skeleton height={160} />}
        {data && (
          <DataTable<Rate>
            caption={t('finance.rates.title')}
            rows={data.items}
            rowKey={(r) => r.id}
            getRowHref={archived ? undefined : (r) => withCarried(`/financeiro/configuracoes/custos-hora/${r.id}`, view.carried)}
            primaryColumn="subject"
            empty={<EmptyState size="compact" title={archived ? t('finance.rates.noneArchived') : t('finance.rates.none')} description={archived ? undefined : t('finance.rates.noneHint')} />}
            columns={[
              {
                key: 'subject',
                header: t('finance.rates.subject'),
                cell: (r) => (
                  <span className="fin-cell-name">
                    {r.subjectName ?? (r.subjectId ? t('finance.rates.removedSubject') : t(r.kind === 'professional' ? 'finance.rates.defaultProfessional' : 'finance.rates.defaultRoom'))}
                    <Pill size="sm" tone="line">
                      {t(r.kind === 'professional' ? 'finance.rates.professional' : 'finance.rates.room')}
                    </Pill>
                  </span>
                ),
              },
              { key: 'unit', header: t('finance.rates.unit'), hideOnMobile: true, cell: (r) => r.clinicName },
              { key: 'from', header: t('finance.rates.effectiveFrom'), hideOnMobile: true, cell: (r) => day(r.effectiveFrom, locale, true) },
              { key: 'cost', header: t('finance.rates.hourly'), numeric: true, cell: (r) => money(r.hourlyCostCents, r.currency, locale) },
              ...(archived && manage
                ? [
                    {
                      key: 'restore',
                      header: t('finance.col.actions'),
                      cell: (r: Rate) => (
                        <Button size="sm" variant="ghost" loading={busy === r.id} onClick={() => void restore(r)}>
                          {t('finance.rates.restore')}
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Card>
    </section>
  );
}
