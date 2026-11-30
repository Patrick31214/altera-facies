'use client';

import { Button, DataTable, Field, MoneyInput, NumberInput, SegmentedControl, Select, TextInput } from '@af/ui';
import { useState } from 'react';
import { RouteModal, RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../shared';
import type { UsageMeter } from '../types';
import { METER_KEYS, meterLabel, meterUnit } from './meters';

/**
 * A usage meter's price (/founder/gastos/precos/[meterKey]). Prices are versioned: saving closes the
 * current price and starts a new one, so past usage keeps the price it was charged at.
 */
export function UsagePriceOverlay({ mode, meter }: { mode: 'intercepted' | 'page'; meter: UsageMeter }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const manage = can('platform.usage_price.manage', { kind: 'platform' });
  const cur = meter.current;
  const [price, setPrice] = useState<number | null>(cur?.unitPriceCents ?? null);
  const [cost, setCost] = useState<number | null>(cur?.unitCostCents ?? 0);
  const [per, setPer] = useState<number | null>(cur?.perQuantity ?? 1);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'founder-usage-price';
  const valid = price !== null && (per ?? 0) >= 1;
  const unit = meterUnit(t, meter.key, per ?? 1);

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/gastos#precos"
      size="lg"
      eyebrow={t('founder.spend.prices')}
      title={meterLabel(t, meter.key)}
      description={t('founder.spend.priceBody')}
      footer={
        <WithOverlay>
          {(overlay) =>
            manage ? (
              <>
                <Button variant="ghost" onClick={() => overlay.close()}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                  {t('founder.spend.savePrice')}
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.close')}
              </Button>
            )
          }
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            {manage && (
              <form
                id={formId}
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!valid) return;
                  void (async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await call((api) =>
                        api.POST('/founder/usage-prices', {
                          body: { meterKey: meter.key, unitPriceCents: price ?? 0, unitCostCents: cost ?? 0, perQuantity: per ?? 1, note: note.trim() || null },
                        }),
                      );
                      overlay.closeAfterSave();
                    } catch (err) {
                      setError(err);
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              >
                <div className="founder-fields">
                  <Field label={t('founder.spend.unitPrice')} hint={t('founder.spend.unitPriceHint')} required error={fieldError(t, error, 'unitPriceCents')}>
                    <MoneyInput value={price} maxCents={10_000_000} onValueChange={setPrice} />
                  </Field>
                  <Field label={t('founder.spend.unitCost')} hint={t('founder.spend.unitCostHint')} error={fieldError(t, error, 'unitCostCents')}>
                    <MoneyInput value={cost} maxCents={10_000_000} onValueChange={setCost} />
                  </Field>
                  <Field label={t('founder.spend.perQuantity')} hint={t('founder.spend.perQuantityHint', { unit: meterUnit(t, meter.key) })} required error={fieldError(t, error, 'perQuantity')}>
                    <NumberInput value={per} min={1} max={1_000_000} onValueChange={setPer} />
                  </Field>
                </div>
                <Field label={t('founder.spend.note')} optional>
                  <TextInput value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
                </Field>
                <p className="muted small">
                  {price !== null
                    ? t('founder.spend.pricePreview', { price: fmt.money(price), qty: fmt.int(per ?? 1), unit, cost: fmt.money(cost ?? 0) })
                    : t('founder.spend.noPrice')}
                </p>
                <ActionError error={error} />
              </form>
            )}
            <section className="founder-section" aria-labelledby="founder-price-history">
              <h3 id="founder-price-history" className="af-eyebrow">
                {t('founder.spend.history')}
              </h3>
              <DataTable
                caption={t('founder.spend.history')}
                density="compact"
                rows={meter.history}
                rowKey={(p) => p.id}
                columns={[
                  { key: 'from', header: t('founder.spend.col.from'), cell: (p) => fmt.dateTime(p.effectiveFrom) },
                  { key: 'until', header: t('founder.spend.col.until'), cell: (p) => (p.effectiveUntil ? fmt.dateTime(p.effectiveUntil) : t('founder.spend.current')) },
                  { key: 'price', header: t('founder.spend.col.price'), numeric: true, cell: (p) => fmt.money(p.unitPriceCents, p.currency) },
                  { key: 'cost', header: t('founder.spend.col.cost'), numeric: true, cell: (p) => fmt.money(p.unitCostCents, p.currency) },
                  { key: 'per', header: t('founder.spend.col.per'), numeric: true, cell: (p) => fmt.int(p.perQuantity) },
                  { key: 'note', header: t('founder.spend.note'), hideOnMobile: true, cell: (p) => p.note ?? '—' },
                ]}
              />
            </section>
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}

export interface LimitPrefill {
  scopeType: 'platform' | 'organization';
  organizationId: string | null;
  meterKey: string;
  period: 'day' | 'month';
  measure: 'cost' | 'amount';
  limitCents: number | null;
  alertAtPct: number;
}

/** Create or replace a spending limit (/founder/gastos/limites/novo); same scope, meter, period and measure replaces. */
export function SpendLimitOverlay({ mode, prefill, orgs }: { mode: 'intercepted' | 'page'; prefill: LimitPrefill; orgs: readonly { id: string; name: string }[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const [d, setD] = useState<LimitPrefill>(prefill);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'founder-spend-limit';
  const valid = d.limitCents !== null && (d.scopeType === 'platform' || !!d.organizationId) && d.alertAtPct >= 1 && d.alertAtPct <= 100;
  const set = <K extends keyof LimitPrefill>(k: K, v: LimitPrefill[K]) => setD((s) => ({ ...s, [k]: v }));

  return (
    <RouteModal
      mode={mode}
      parentHref="/founder/gastos#limites"
      size="lg"
      eyebrow={t('founder.spend.limits')}
      title={t('founder.spend.limitTitle')}
      description={t('founder.spend.limitBody')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                {t('founder.spend.saveLimit')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/spend/limits', {
                      body: {
                        scopeType: d.scopeType,
                        organizationId: d.scopeType === 'organization' ? d.organizationId : null,
                        meterKey: d.meterKey,
                        period: d.period,
                        measure: d.measure,
                        limitCents: d.limitCents ?? 0,
                        alertAtPct: d.alertAtPct,
                      },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="founder-fields founder-fields--wide">
              <div className="stack">
                <span className="af-eyebrow">{t('founder.spend.col.scope')}</span>
                <SegmentedControl
                  aria-label={t('founder.spend.col.scope')}
                  value={d.scopeType}
                  onValueChange={(v) => set('scopeType', v)}
                  options={[
                    { value: 'platform', label: t('founder.spend.scopePlatform') },
                    { value: 'organization', label: t('founder.spend.scopeOrganization') },
                  ]}
                />
              </div>
              {d.scopeType === 'organization' && (
                <Field label={t('founder.spend.col.org')} required error={fieldError(t, error, 'organizationId')}>
                  <Select value={d.organizationId ?? ''} onValueChange={(v) => set('organizationId', v)} options={orgs.map((o) => ({ value: o.id, label: o.name }))} />
                </Field>
              )}
              <Field label={t('founder.spend.col.meter')} error={fieldError(t, error, 'meterKey')}>
                <Select
                  value={d.meterKey}
                  onValueChange={(v) => set('meterKey', v)}
                  options={[{ value: '*', label: t('founder.meter.all') }, ...METER_KEYS.map((k) => ({ value: k, label: meterLabel(t, k) }))]}
                />
              </Field>
              <div className="stack">
                <span className="af-eyebrow">{t('founder.spend.col.period')}</span>
                <SegmentedControl
                  aria-label={t('founder.spend.col.period')}
                  value={d.period}
                  onValueChange={(v) => set('period', v)}
                  options={[
                    { value: 'day', label: t('founder.spend.perDay') },
                    { value: 'month', label: t('founder.spend.perMonth') },
                  ]}
                />
              </div>
              <div className="stack">
                <span className="af-eyebrow">{t('founder.spend.col.measure')}</span>
                <SegmentedControl
                  aria-label={t('founder.spend.col.measure')}
                  value={d.measure}
                  onValueChange={(v) => set('measure', v)}
                  options={[
                    { value: 'cost', label: t('founder.spend.measureCost') },
                    { value: 'amount', label: t('founder.spend.measureAmount') },
                  ]}
                />
              </div>
              <Field label={t('founder.spend.limitValue')} required error={fieldError(t, error, 'limitCents')}>
                <MoneyInput value={d.limitCents} maxCents={10_000_000_000} onValueChange={(v) => set('limitCents', v)} />
              </Field>
              <Field label={t('founder.spend.alertAt')} hint={t('founder.spend.alertAtHint')} error={fieldError(t, error, 'alertAtPct')}>
                <NumberInput value={d.alertAtPct} min={1} max={100} unit="%" onValueChange={(v) => set('alertAtPct', v ?? 80)} />
              </Field>
            </div>
            <p className="muted small">{t('founder.spend.replaceNote')}</p>
            <ActionError error={error} />
          </form>
        )}
      </WithOverlay>
    </RouteModal>
  );
}
