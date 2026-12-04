'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, Pill, SegmentedControl, Skeleton, useToast } from '@af/ui';
import { Sparkle, Tag } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { money, percentBp, priceChangeBp, signedPercentBp } from './format';
import type { PricingItem } from './types';
import { withCarried } from './url';

/**
 * /financeiro/precos — Smart Pricing: per procedure, the current price, its real cost per session
 * and the suggested price from the deterministic engine (cost, target margin, the clinic's market
 * band and demand). A suggestion is only a proposal: it opens in a sheet where a person with
 * permission confirms, adjusts or dismisses it (law 8). `?procedimento=` focuses one procedure,
 * `?situacao=abertas` shows only the open suggestions.
 */
export function PricingView() {
  const { t, locale, can, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const view = useFinanceView();
  const focus = view.params.get('procedimento');
  const onlyOpen = view.params.get('situacao') === 'abertas';
  const [inactive, setInactive] = useState(false);
  const { data, error, reload } = useFinanceLoad('/financeiro/precos', () => call((api) => api.GET('/finance/pricing', { params: { query: inactive ? { includeInactive: 'true' } : {} } })), [inactive, selection.orgId]);
  const [busy, setBusy] = useState<string | null>(null);
  const org = selection.orgId ? ({ kind: 'organization', orgId: selection.orgId } as const) : ({ kind: 'any' } as const);
  const canGenerate = can('finance.pricing.generate', org);
  const canBand = can('finance.settings.manage', org);
  const rows = (data?.items ?? []).filter((i) => !onlyOpen || i.suggestion?.status === 'open');

  useEffect(() => {
    if (data && focus) document.getElementById(`price-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [data, focus]);

  const generate = async (procedureId?: string) => {
    setBusy(procedureId ?? 'all');
    try {
      const r = await call((api) => api.POST('/finance/pricing/suggestions', { body: procedureId ? { procedureId } : {} }));
      toast.success(t('finance.pricing.generated', { count: r.items.length }));
      await reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const open = (data?.items ?? []).filter((i) => i.suggestion?.status === 'open').length;

  return (
    <FinanceFrame section="precos" showPeriod={false} subtitle={data ? t('finance.pricing.subtitle', { margin: percentBp(data.settings.targetMarginBp, locale), days: data.settings.pricingLookbackDays }) : undefined}>
      <div className="fin-filters">
        <SegmentedControl<'all' | 'open'>
          size="sm"
          aria-label={t('finance.pricing.filter')}
          value={onlyOpen ? 'open' : 'all'}
          onValueChange={(v) => view.set({ situacao: v === 'open' ? 'abertas' : null })}
          options={[
            { value: 'all', label: t('finance.pricing.all') },
            { value: 'open', label: t('finance.pricing.openCount', { count: open }) },
          ]}
        />
        <SegmentedControl<'active' | 'inactive'>
          size="sm"
          aria-label={t('finance.pricing.procedures')}
          value={inactive ? 'inactive' : 'active'}
          onValueChange={(v) => setInactive(v === 'inactive')}
          options={[
            { value: 'active', label: t('finance.pricing.activeOnly') },
            { value: 'inactive', label: t('finance.pricing.withInactive') },
          ]}
        />
        {canGenerate && (
          <Button size="sm" leadingIcon={<Icon icon={Sparkle} />} loading={busy === 'all'} onClick={() => void generate()}>
            {t('finance.pricing.generate')}
          </Button>
        )}
      </div>
      <p className="muted small fin-note">{t('finance.pricing.howItWorks')}</p>
      {error ? <ErrorText error={error} /> : null}
      {!data && !error && <Skeleton height={240} />}
      {data && (
        <Card padding="none" eyebrow={t('finance.nav.pricing')}>
          <DataTable<PricingItem>
            caption={t('finance.nav.pricing')}
            rows={rows}
            rowKey={(i) => i.procedure.id}
            activeRowKey={focus ?? undefined}
            getRowHref={(i) => withCarried(i.suggestion ? `/financeiro/precos/${i.suggestion.id}` : `/financeiro/precos/procedimentos/${i.procedure.id}/faixa`, view.carried)}
            primaryColumn="name"
            empty={<EmptyState size="compact" title={onlyOpen ? t('finance.pricing.noneOpen') : t('finance.pricing.none')} description={onlyOpen ? undefined : t('finance.pricing.noneHint')} />}
            columns={[
              {
                key: 'name',
                header: t('finance.col.procedure'),
                cell: (i) => (
                  <span id={`price-${i.procedure.id}`} className="fin-cell-name">
                    {i.procedure.name}
                    {!i.procedure.active && (
                      <Pill size="sm" tone="neutral">
                        {t('finance.pricing.inactive')}
                      </Pill>
                    )}
                  </span>
                ),
              },
              { key: 'price', header: t('finance.pricing.current'), numeric: true, cell: (i) => (i.procedure.price ? money(i.procedure.price.amountCents, i.procedure.price.currency, locale) : t('finance.pricing.noPrice')) },
              { key: 'cost', header: t('finance.pricing.costPerSession'), numeric: true, hideOnMobile: true, cell: (i) => (i.suggestion ? money(i.suggestion.costPerSessionCents, i.suggestion.currency, locale) : '—') },
              {
                key: 'suggested',
                header: t('finance.pricing.suggested'),
                numeric: true,
                cell: (i) => {
                  const s = i.suggestion;
                  if (!s) return '—';
                  const change = priceChangeBp(s);
                  return (
                    <span className="fin-suggested">
                      {money(s.suggestedPriceCents, s.currency, locale)}
                      {change !== null && change !== 0 && <span className="muted small"> {signedPercentBp(change, locale)}</span>}
                    </span>
                  );
                },
              },
              { key: 'margin', header: t('finance.pricing.marginAt'), numeric: true, hideOnMobile: true, cell: (i) => (i.suggestion ? percentBp(i.suggestion.marginAtSuggestedBp, locale) : '—') },
              {
                key: 'status',
                header: t('finance.col.situation'),
                cell: (i) =>
                  i.suggestion ? (
                    <Pill size="sm" tone={i.suggestion.status === 'open' ? 'warn' : i.suggestion.status === 'confirmed' ? 'ok' : 'line'}>
                      {t(`finance.suggestionStatus.${i.suggestion.status}` as MessageKey)}
                    </Pill>
                  ) : i.lastDecision ? (
                    <Pill size="sm" tone="line">
                      {t(`finance.suggestionStatus.${i.lastDecision.status}` as MessageKey)}
                    </Pill>
                  ) : (
                    <span className="muted small">{t('finance.pricing.noSuggestion')}</span>
                  ),
              },
              {
                key: 'act',
                header: t('finance.col.actions'),
                cell: (i) => (
                  <span className="fin-row-actions">
                    {canGenerate && i.suggestion?.status !== 'open' && (
                      <Button size="sm" variant="ghost" loading={busy === i.procedure.id} onClick={() => void generate(i.procedure.id)}>
                        {t('finance.pricing.suggestOne')}
                      </Button>
                    )}
                    {canBand && (
                      <Button size="sm" variant="quiet" leadingIcon={<Icon icon={Tag} />} href={withCarried(`/financeiro/precos/procedimentos/${i.procedure.id}/faixa`, view.carried)}>
                        {i.band ? t('finance.band.edit') : t('finance.band.add')}
                      </Button>
                    )}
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
