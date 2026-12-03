'use client';

import { Button, Checkbox, DataTable, Field, MoneyInput, NumberInput, Pill, PillTabs, PillTabsPanel, Select, TextInput, Textarea, Toggle } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../shared';
import { ReasonModal } from '../ReasonModal';
import type { FounderCountry } from '../types';
import { Notice } from '../../network/Notice';
import { flagOf, providerName } from './CountriesView';
import './countries.css';

export type CountryTab = 'vendas' | 'idioma' | 'pagamentos' | 'precos' | 'uso' | 'formatos';

const PROBLEM_TAB: Record<string, CountryTab> = {
  no_subscription_provider: 'pagamentos',
  no_priced_plan: 'precos',
  currency_mismatch: 'precos',
  no_language: 'idioma',
};
const METHODS = ['card', 'pix', 'boleto', 'debit', 'bank_transfer'] as const;
const PURPOSES = [
  { key: 'subscriptionProviders', purpose: 'subscriptions', label: 'countries.payments.subscriptions' },
  { key: 'clinicProviders', purpose: 'clinic', label: 'countries.payments.clinic' },
  { key: 'payoutProviders', purpose: 'payouts', label: 'countries.payments.payouts' },
] as const;

/** One country (/founder/paises/[countryCode]); the active tab is kept in the URL (?aba=). */
export function CountryOverlay({ mode, data, tab }: { mode: 'intercepted' | 'page'; data: FounderCountry; tab: CountryTab }) {
  const { t, can } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const manage = can('platform.country.manage', { kind: 'platform' });
  const c = data.country;
  const parent = (() => {
    const sp = new URLSearchParams(search.toString());
    sp.delete('aba');
    const qs = sp.toString();
    return `/founder/paises${qs ? `?${qs}` : ''}`;
  })();
  const setTab = (v: string) => {
    const sp = new URLSearchParams(search.toString());
    sp.set('aba', v);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="xl"
      eyebrow={t('countries.title')}
      title={
        <span className="countries-name">
          <span aria-hidden="true" className="countries-flag">
            {flagOf(c.code)}
          </span>
          {c.name}
        </span>
      }
      description={`${c.code} · ${c.currency} · ${c.callingCodes.map((n) => `+${n}`).join(', ')}`}
      headerAside={<Pill tone={data.settings.saleEnabled ? 'ok' : 'line'}>{data.settings.saleEnabled ? t('countries.on') : t('countries.off')}</Pill>}
    >
      <PillTabs
        aria-label={c.name}
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'vendas', label: t('countries.tab.sale'), count: data.readiness.length || undefined },
          { value: 'idioma', label: t('countries.tab.locale') },
          { value: 'pagamentos', label: t('countries.tab.payments') },
          { value: 'precos', label: t('countries.tab.plans') },
          { value: 'uso', label: t('countries.tab.usage') },
          { value: 'formatos', label: t('countries.tab.formats') },
        ]}
      >
        <PillTabsPanel value="vendas">
          <SalePanel data={data} manage={manage} onFix={setTab} />
        </PillTabsPanel>
        <PillTabsPanel value="idioma">
          <LocalePanel data={data} manage={manage} />
        </PillTabsPanel>
        <PillTabsPanel value="pagamentos">
          <PaymentsPanel data={data} manage={manage} />
        </PillTabsPanel>
        <PillTabsPanel value="precos">
          <PlanPricesPanel data={data} manage={manage} />
        </PillTabsPanel>
        <PillTabsPanel value="uso">
          <UsagePanel data={data} manage={manage} />
        </PillTabsPanel>
        <PillTabsPanel value="formatos">
          <FormatsPanel data={data} />
        </PillTabsPanel>
      </PillTabs>
    </RouteSheet>
  );
}

function SalePanel({ data, manage, onFix }: { data: FounderCountry; manage: boolean; onFix: (tab: CountryTab) => void }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const [open, setOpen] = useState(false);
  const on = data.settings.saleEnabled;
  return (
    <WithOverlay>
      {(overlay) => (
        <div className="stack stack--lg countries-panel">
          <section aria-labelledby="countries-sale-title" className="stack">
            <h3 id="countries-sale-title" className="af-eyebrow">
              {t('countries.sale.title')}
            </h3>
            <p>{on ? t('countries.sale.onBody') : t('countries.sale.offBody')}</p>
            {data.settings.launchedAt && <p className="muted small">{t('countries.sale.launched', { date: fmt.dateMedium(data.settings.launchedAt) })}</p>}
            {data.readiness.length === 0 ? (
              <Notice tone="ok">{t('countries.sale.ready')}</Notice>
            ) : (
              <Notice tone="warn" title={t('countries.sale.missing')}>
                <ul className="countries-problems">
                  {data.readiness.map((p) => (
                    <li key={p}>
                      <span>{t(`countries.problem.${p}` as MessageKey)}</span>
                      {PROBLEM_TAB[p] && (
                        <Button size="sm" variant="ghost" onClick={() => onFix(PROBLEM_TAB[p] as CountryTab)}>
                          {t('countries.fixIt')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            {manage && (
              <div>
                <Button variant={on ? 'danger' : 'nacre'} disabled={!on && data.readiness.length > 0} onClick={() => setOpen(true)}>
                  {on ? t('countries.sale.turnOff') : t('countries.sale.turnOn')}
                </Button>
              </div>
            )}
          </section>
          <ReasonModal
            open={open}
            onOpenChange={setOpen}
            danger={on}
            title={on ? t('countries.sale.turnOff') : t('countries.sale.turnOn')}
            description={on ? t('countries.sale.reasonOff') : t('countries.sale.reasonOn')}
            confirmLabel={on ? t('countries.sale.turnOff') : t('countries.sale.turnOn')}
            onConfirm={async (reason) => {
              await call((api) => api.POST('/founder/countries/{countryCode}/sale', { params: { path: { countryCode: data.country.code } }, body: { enabled: !on, reason } }));
              overlay.closeAfterSave();
            }}
          />
        </div>
      )}
    </WithOverlay>
  );
}

function LocalePanel({ data, manage }: { data: FounderCountry; manage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const s = data.settings;
  const [currency, setCurrency] = useState(s.currency);
  const [languages, setLanguages] = useState(s.languages.join(', '));
  const [locale, setLocale] = useState(s.defaultLocale);
  const [tz, setTz] = useState(s.defaultTimeZone);
  const [taxIncluded, setTaxIncluded] = useState(s.pricesIncludeTax);
  const [note, setNote] = useState(s.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const currencies = [...new Set([data.country.currency, s.currency, 'USD', 'EUR'])];
  const langs = languages
    .split(',')
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    <WithOverlay>
      {(overlay) => (
        <form
          className="stack countries-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await call((api) =>
                  api.PATCH('/founder/countries/{countryCode}', {
                    params: { path: { countryCode: data.country.code } },
                    body: { ...(currency !== s.currency ? { currency } : {}), languages: langs, defaultLocale: locale, defaultTimeZone: tz, pricesIncludeTax: taxIncluded, note: note.trim() || null },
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
            <Field label={t('countries.locale.currency')} hint={s.saleEnabled ? t('countries.locale.currencyLocked') : undefined}>
              <Select value={currency} disabled={!manage || s.saleEnabled} onValueChange={setCurrency} options={currencies.map((x) => ({ value: x, label: x }))} />
            </Field>
            <Field label={t('countries.locale.defaultLocale')}>
              <Select
                value={locale}
                disabled={!manage}
                onValueChange={(v) => setLocale(v)}
                options={[
                  { value: 'pt-BR', label: 'Português (Brasil)' },
                  { value: 'en', label: 'English' },
                  { value: 'es', label: 'Español' },
                ]}
              />
            </Field>
            <Field label={t('countries.locale.timeZone')} error={fieldError(t, error, 'defaultTimeZone')}>
              <Select value={tz} disabled={!manage} onValueChange={setTz} options={data.country.timeZones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))} />
            </Field>
          </div>
          <Field label={t('countries.locale.languages')} hint={t('countries.locale.languagesHint')} error={fieldError(t, error, 'languages', 'languages.0')}>
            <TextInput value={languages} disabled={!manage} maxLength={200} onChange={(e) => setLanguages(e.target.value)} />
          </Field>
          <label className="countries-toggle">
            <Toggle checked={taxIncluded} disabled={!manage} onCheckedChange={setTaxIncluded} aria-label={t('countries.locale.taxIncluded')} />
            <span>{t('countries.locale.taxIncluded')}</span>
          </label>
          <Field label={t('countries.locale.note')} optional>
            <Textarea value={note} disabled={!manage} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <ActionError error={error} />
          {manage && (
            <div className="countries-actions">
              <Button type="submit" loading={busy} disabled={langs.length === 0}>
                {t('common.save')}
              </Button>
            </div>
          )}
        </form>
      )}
    </WithOverlay>
  );
}

function PaymentsPanel({ data, manage }: { data: FounderCountry; manage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const s = data.settings;
  const [sel, setSel] = useState({ subscriptionProviders: s.subscriptionProviders, clinicProviders: s.clinicProviders, payoutProviders: s.payoutProviders });
  const [methods, setMethods] = useState<string[]>(s.paymentMethods);
  const [installments, setInstallments] = useState<number | null>(s.maxInstallments);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const available = new Set(data.providers.flatMap((p) => p.methods));
  const toggle = (list: readonly string[], id: string, on: boolean) => (on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id));
  if (data.providers.length === 0) return <Notice tone="warn">{t('countries.payments.none')}</Notice>;
  return (
    <WithOverlay>
      {(overlay) => (
        <form
          className="stack stack--lg countries-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await call((api) =>
                  api.PATCH('/founder/countries/{countryCode}', {
                    params: { path: { countryCode: data.country.code } },
                    body: { ...sel, paymentMethods: methods as ('card' | 'pix' | 'boleto' | 'debit' | 'bank_transfer')[], maxInstallments: installments ?? 1 },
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
          {PURPOSES.map((p) => {
            const options = data.providers.filter((x) => x.purposes.includes(p.purpose));
            return (
              <fieldset key={p.key} className="countries-fieldset">
                <legend className="af-eyebrow">{t(p.label)}</legend>
                <p className="muted small">{t('countries.payments.order')}</p>
                {options.length === 0 ? (
                  <p className="small">—</p>
                ) : (
                  options.map((o) => (
                    <Checkbox
                      key={o.id}
                      disabled={!manage}
                      checked={sel[p.key].includes(o.id)}
                      onCheckedChange={(on) => setSel((cur) => ({ ...cur, [p.key]: toggle(cur[p.key], o.id, on) }))}
                      label={`${providerName(o.id)}${sel[p.key].includes(o.id) ? ` · ${sel[p.key].indexOf(o.id) + 1}º` : ''}`}
                      description={`${o.methods.map((m) => t(`countries.method.${m}` as MessageKey)).join(' · ')}${o.maxInstallments > 1 ? ` · ${t('countries.payments.upTo', { n: o.maxInstallments })}` : ''}${p.purpose === 'clinic' ? ` · ${t(`countries.payments.onboarding.${o.clinicOnboarding}` as MessageKey)}` : ''}`}
                    />
                  ))
                )}
                {fieldError(t, error, p.key) && <p className="af-error-text">{fieldError(t, error, p.key)}</p>}
              </fieldset>
            );
          })}
          <fieldset className="countries-fieldset">
            <legend className="af-eyebrow">{t('countries.payments.methods')}</legend>
            <div className="countries-methods">
              {METHODS.filter((m) => available.has(m) || methods.includes(m)).map((m) => (
                <Checkbox key={m} disabled={!manage} checked={methods.includes(m)} onCheckedChange={(on) => setMethods((cur) => toggle(cur, m, on))} label={t(`countries.method.${m}` as MessageKey)} />
              ))}
            </div>
          </fieldset>
          <Field label={t('countries.payments.installments')}>
            <NumberInput value={installments} min={1} max={24} disabled={!manage} onValueChange={setInstallments} />
          </Field>
          <ActionError error={error} />
          {manage && (
            <div className="countries-actions">
              <Button type="submit" loading={busy} disabled={methods.length === 0}>
                {t('common.save')}
              </Button>
            </div>
          )}
        </form>
      )}
    </WithOverlay>
  );
}

function PlanPricesPanel({ data, manage }: { data: FounderCountry; manage: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const currency = data.settings.currency;
  const initial = Object.fromEntries(
    data.planPrices.map((p) => [p.planId, { monthly: p.source === 'country' ? p.priceMonthlyCents : null, annual: p.source === 'country' ? p.priceAnnualCents : null }]),
  );
  const [prices, setPrices] = useState<Record<string, { monthly: number | null; annual: number | null }>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const changed = data.planPrices.filter((p) => {
    const a = prices[p.planId];
    const b = initial[p.planId];
    return a?.monthly !== b?.monthly || a?.annual !== b?.annual;
  });
  const incomplete = changed.some((p) => (prices[p.planId]?.monthly === null) !== (prices[p.planId]?.annual === null));
  return (
    <WithOverlay>
      {(overlay) => (
        <form
          className="stack countries-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await call((api) =>
                  api.PUT('/founder/countries/{countryCode}/plan-prices', {
                    params: { path: { countryCode: data.country.code } },
                    body: { prices: changed.map((p) => ({ planId: p.planId, priceMonthlyCents: prices[p.planId]?.monthly ?? null, priceAnnualCents: prices[p.planId]?.annual ?? null })) },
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
          <p>{t('countries.plans.body', { currency })}</p>
          {data.country.code === 'BR' && <p className="muted small">{t('countries.plans.bodyBrazil')}</p>}
          <DataTable
            caption={t('countries.tab.plans')}
            density="compact"
            rows={data.planPrices}
            rowKey={(p) => p.planId}
            columns={[
              {
                key: 'plan',
                header: t('shell.founder.plans'),
                cell: (p) => (
                  <span className="stack stack--xs">
                    <strong>{p.planName}</strong>
                    <span className="muted small">{t('countries.plans.base', { price: fmt.money(p.basePriceMonthlyCents, p.baseCurrency) })}</span>
                    {p.source === 'plan' && prices[p.planId]?.monthly === null && <Pill tone="line">{t('countries.plans.fromPlan')}</Pill>}
                    {p.source === null && prices[p.planId]?.monthly === null && <Pill tone="line">{t('countries.plans.notSold')}</Pill>}
                  </span>
                ),
              },
              {
                key: 'monthly',
                header: t('countries.plans.monthly'),
                cell: (p) => (
                  <MoneyInput
                    aria-label={`${p.planName} · ${t('countries.plans.monthly')}`}
                    currency={currency}
                    disabled={!manage}
                    value={prices[p.planId]?.monthly ?? null}
                    onValueChange={(v) => setPrices((cur) => ({ ...cur, [p.planId]: { monthly: v, annual: cur[p.planId]?.annual ?? null } }))}
                  />
                ),
              },
              {
                key: 'annual',
                header: t('countries.plans.annual'),
                cell: (p) => (
                  <MoneyInput
                    aria-label={`${p.planName} · ${t('countries.plans.annual')}`}
                    currency={currency}
                    disabled={!manage}
                    value={prices[p.planId]?.annual ?? null}
                    onValueChange={(v) => setPrices((cur) => ({ ...cur, [p.planId]: { monthly: cur[p.planId]?.monthly ?? null, annual: v } }))}
                  />
                ),
              },
            ]}
          />
          <ActionError error={error} />
          {manage && (
            <div className="countries-actions">
              <Button type="submit" loading={busy} disabled={changed.length === 0 || incomplete}>
                {t('countries.plans.save')}
              </Button>
            </div>
          )}
        </form>
      )}
    </WithOverlay>
  );
}

function UsagePanel({ data, manage }: { data: FounderCountry; manage: boolean }) {
  const { t } = useApp();
  return (
    <div className="stack countries-panel">
      <p>{t('countries.usage.body')}</p>
      <div className="stack">
        {data.usagePrices.map((u) => (
          <UsageRow key={u.meterKey} code={data.country.code} currency={data.settings.currency} row={u} manage={manage} />
        ))}
      </div>
    </div>
  );
}

function UsageRow({ code, currency, row, manage }: { code: string; currency: string; row: FounderCountry['usagePrices'][number]; manage: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const own = row.source === 'country';
  const [price, setPrice] = useState<number | null>(own ? row.unitPriceCents : null);
  const [cost, setCost] = useState<number | null>(own ? row.unitCostCents : 0);
  const [per, setPer] = useState<number | null>(own ? row.perQuantity : 1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = (unitPriceCents: number | null, overlay: { closeAfterSave: () => void }) =>
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        await call((api) =>
          api.POST('/founder/countries/{countryCode}/usage-prices', {
            params: { path: { countryCode: code } },
            body: { meterKey: row.meterKey, unitPriceCents, unitCostCents: cost ?? 0, perQuantity: per ?? 1 },
          }),
        );
        overlay.closeAfterSave();
      } catch (err) {
        setError(err);
      } finally {
        setBusy(false);
      }
    })();
  return (
    <WithOverlay>
      {(overlay) => (
        <section className="countries-usage" aria-label={row.label}>
          <div className="countries-usage__head">
            <strong>{row.label}</strong>
            <Pill tone={own ? 'ok' : 'line'}>{own ? t('countries.usage.own') : row.source === 'default' ? t('countries.usage.default') : t('countries.usage.unset')}</Pill>
            {row.unitPriceCents !== null && row.currency && (
              <span className="muted small">
                {fmt.money(row.unitPriceCents, row.currency)} / {fmt.int(row.perQuantity ?? 1)} {row.unit}
              </span>
            )}
          </div>
          {manage && (
            <div className="countries-usage__form">
              <Field label={t('countries.usage.price')}>
                <MoneyInput currency={currency} value={price} onValueChange={setPrice} maxCents={10_000_000} />
              </Field>
              <Field label={t('countries.usage.cost')}>
                <MoneyInput currency={currency} value={cost} onValueChange={setCost} maxCents={10_000_000} />
              </Field>
              <Field label={t('countries.usage.per')}>
                <NumberInput value={per} min={1} max={1_000_000} onValueChange={setPer} unit={row.unit} />
              </Field>
              <div className="countries-usage__buttons">
                <Button size="sm" loading={busy} disabled={price === null} onClick={() => save(price, overlay)}>
                  {t('countries.usage.save')}
                </Button>
                {own && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null, overlay)}>
                    {t('countries.usage.reset')}
                  </Button>
                )}
              </div>
            </div>
          )}
          <ActionError error={error} />
        </section>
      )}
    </WithOverlay>
  );
}

function FormatsPanel({ data }: { data: FounderCountry }) {
  const { t } = useApp();
  const c = data.country;
  const labelOf = (f: { field: string; labelKind: string }): string => {
    switch (f.field) {
      case 'line1':
        return t('countries.field.street');
      case 'line2':
        return t('countries.field.street2');
      case 'district':
        return t(`countries.field.district.${f.labelKind}` as MessageKey);
      case 'city':
        return t(`countries.field.city.${f.labelKind}` as MessageKey);
      case 'region':
        return t(`countries.field.region.${f.labelKind}` as MessageKey);
      case 'postalCode':
        return t(`countries.field.postal.${c.code === 'BR' ? 'cep' : f.labelKind}` as MessageKey);
      default:
        return t('countries.field.sorting');
    }
  };
  return (
    <dl className="countries-formats countries-panel">
      <dt>{t('countries.formats.taxIds')}</dt>
      <dd>
        <ul>
          {c.taxIdTypes.map((x) => (
            <li key={x.id}>
              <strong>{x.abbreviation}</strong> · {t(`countries.formats.entity.${x.entity}` as MessageKey)} · <span className="muted">{x.checksum ? t('countries.formats.checksum') : t('countries.formats.noChecksum')}</span>
            </li>
          ))}
        </ul>
      </dd>
      <dt>{t('countries.formats.callingCode')}</dt>
      <dd>{c.callingCodes.map((n) => `+${n}`).join(', ')}</dd>
      <dt>{t('countries.formats.phone')}</dt>
      <dd>{c.phoneExample ?? '—'}</dd>
      <dt>{t('countries.formats.address')}</dt>
      <dd>
        <ol className="countries-layout">
          {c.address.layout.map((line, i) => (
            <li key={i}>
              {line.map((f) => (
                <span key={f.field} className="countries-layout__field">
                  {labelOf(f)}
                  {f.required ? ' *' : ''}
                </span>
              ))}
            </li>
          ))}
        </ol>
        {c.address.regions.length > 0 && <p className="muted small">{t('countries.formats.regions', { count: c.address.regions.length })}</p>}
      </dd>
      {c.address.postalCodeExamples.length > 0 && (
        <>
          <dt>{t('countries.formats.postalExamples')}</dt>
          <dd>{c.address.postalCodeExamples.join(' · ')}</dd>
        </>
      )}
      <dt>{t('countries.formats.languages')}</dt>
      <dd>{c.languages.map((l) => l.name).join(' · ') || '—'}</dd>
      <dt>{t('countries.formats.timeZones')}</dt>
      <dd>{c.timeZones.map((z) => z.replace(/_/g, ' ')).join(' · ')}</dd>
    </dl>
  );
}
