'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Field, Icon, MoneyInput, NumberInput, Pill, RadioCardGroup, SegmentedControl, Skeleton, Toggle, useToast } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { FinanceFrame, useFinanceLoad, useFinanceView } from './FinanceFrame';
import { fieldMessage } from './fields';
import { day, money } from './format';
import type { FinanceSettings, Rate } from './types';
import { withCarried } from './url';

type Draft = {
  targetMargin: number | null;
  lookback: number | null;
  rounding: number | null;
  autoRounding: boolean;
  cardSettlement: FinanceSettings['cardSettlement'];
  marginDrop: number | null;
  overdueDays: number | null;
};

const draftOf = (s: FinanceSettings): Draft => ({
  targetMargin: s.targetMarginBp / 100,
  lookback: s.pricingLookbackDays,
  rounding: s.priceRoundingMinor,
  autoRounding: s.priceRoundingMinor === null,
  cardSettlement: s.cardSettlement,
  marginDrop: s.marginDropAlertBp / 100,
  overdueDays: s.overdueAlertDays,
});

/**
 * /financeiro/configuracoes: how Finance AI and Smart Pricing compute (target margin, lookback,
 * price rounding, card settlement, alert thresholds) and the hourly cost of professionals and rooms
 * per unit (`?secao=custos-hora`). Saving keeps the person on the page with "Alterações salvas".
 */
export function SettingsView() {
  const { t, can, selection } = useApp();
  const view = useFinanceView();
  const section = view.params.get('secao');
  useEffect(() => {
    if (section) document.getElementById(`fin-${section}`)?.scrollIntoView({ block: 'start' });
  }, [section]);
  const org = selection.orgId ? ({ kind: 'organization', orgId: selection.orgId } as const) : ({ kind: 'any' } as const);
  return (
    <FinanceFrame section="configuracoes" showPeriod={false} subtitle={t('finance.settings.subtitle')}>
      {can('finance.settings.read', org) && <SettingsForm manage={can('finance.settings.manage', org)} />}
      <RatesCard />
    </FinanceFrame>
  );
}

function SettingsForm({ manage }: { manage: boolean }) {
  const { t, locale, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [settings, setSettings] = useState<FinanceSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call((api) => api.GET('/finance/settings', { params: { query: { allUnits: 'true' } } })).then(
      (s) => {
        setSettings(s);
        setDraft(draftOf(s));
      },
      (e: unknown) => setLoadError(e),
    );
  }, [call, selection.orgId]);
  if (loadError) return <ErrorText error={loadError} />;
  if (!settings || !draft) return <Skeleton height={300} />;
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const valid =
    draft.targetMargin !== null && draft.targetMargin >= 0 && draft.targetMargin <= 95 && draft.lookback !== null && draft.lookback >= 14 && draft.lookback <= 730 && (draft.autoRounding || (draft.rounding !== null && draft.rounding >= 1)) && draft.marginDrop !== null && draft.marginDrop >= 1 && draft.marginDrop <= 100 && draft.overdueDays !== null && draft.overdueDays >= 1 && draft.overdueDays <= 365;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const next = await call((api) =>
        api.PATCH('/finance/settings', {
          body: {
            targetMarginBp: Math.round((draft.targetMargin ?? 0) * 100),
            pricingLookbackDays: draft.lookback ?? 90,
            priceRoundingMinor: draft.autoRounding ? null : draft.rounding,
            cardSettlement: draft.cardSettlement,
            marginDropAlertBp: Math.round((draft.marginDrop ?? 0) * 100),
            overdueAlertDays: draft.overdueDays ?? 1,
          },
        }),
      );
      setSettings(next);
      setDraft(draftOf(next));
      toast.success();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card eyebrow={t('finance.settings.title')}>
      <form
        className="stack fin-settings"
        onSubmit={(e) => {
          e.preventDefault();
          if (manage) void save();
        }}
      >
        <div className="fin-row2">
          <Field label={t('finance.settings.targetMargin')} hint={t('finance.settings.targetMarginHint')} error={fieldMessage(t, error, 'targetMarginBp')}>
            <NumberInput value={draft.targetMargin} onValueChange={(v) => set({ targetMargin: v })} min={0} max={95} step={0.5} decimals={1} unit="%" disabled={!manage} />
          </Field>
          <Field label={t('finance.settings.lookback')} hint={t('finance.settings.lookbackHint')} error={fieldMessage(t, error, 'pricingLookbackDays')}>
            <NumberInput value={draft.lookback} onValueChange={(v) => set({ lookback: v })} min={14} max={730} step={1} unit={t('finance.settings.days')} disabled={!manage} />
          </Field>
        </div>
        <Field label={t('finance.settings.rounding')} hint={draft.autoRounding ? t('finance.settings.roundingAuto') : t('finance.settings.roundingHint')} error={fieldMessage(t, error, 'priceRoundingMinor')}>
          <div className="fin-inline">
            <Toggle checked={draft.autoRounding} onCheckedChange={(c) => set({ autoRounding: c, rounding: c ? null : (draft.rounding ?? 100) })} disabled={!manage} aria-label={t('finance.settings.roundingAutoLabel')} />
            <span>{t('finance.settings.roundingAutoLabel')}</span>
            {!draft.autoRounding && <MoneyInput value={draft.rounding} currency={settings.currency} onValueChange={(v) => set({ rounding: v })} disabled={!manage} aria-label={t('finance.settings.rounding')} />}
          </div>
        </Field>
        <div id="fin-liquidacao">
          <Field label={t('finance.settings.cardSettlement')}>
            <RadioCardGroup<FinanceSettings['cardSettlement']>
              value={draft.cardSettlement}
              disabled={!manage}
              onValueChange={(v) => set({ cardSettlement: v })}
              columns={2}
              options={[
                { value: 'upfront', title: t('finance.settings.upfront'), description: t('finance.settings.upfrontHint') },
                { value: 'per_installment', title: t('finance.settings.perInstallment'), description: t('finance.settings.perInstallmentHint') },
              ]}
            />
          </Field>
        </div>
        <div className="fin-row2">
          <Field label={t('finance.settings.marginDrop')} hint={t('finance.settings.marginDropHint')} error={fieldMessage(t, error, 'marginDropAlertBp')}>
            <NumberInput value={draft.marginDrop} onValueChange={(v) => set({ marginDrop: v })} min={1} max={100} step={0.5} decimals={1} unit={t('finance.settings.points')} disabled={!manage} />
          </Field>
          <Field label={t('finance.settings.overdueDays')} hint={t('finance.settings.overdueDaysHint')} error={fieldMessage(t, error, 'overdueAlertDays')}>
            <NumberInput value={draft.overdueDays} onValueChange={(v) => set({ overdueDays: v })} min={1} max={365} step={1} unit={t('finance.settings.days')} disabled={!manage} />
          </Field>
        </div>
        <p className="muted small">{t('finance.settings.currency', { currency: settings.currency, example: money(12345, settings.currency, locale) })}</p>
        <ActionError error={error} />
        {manage && (
          <div className="fin-actions">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(draftOf(settings))}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={!valid}>
              {t('common.save')}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function RatesCard() {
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
