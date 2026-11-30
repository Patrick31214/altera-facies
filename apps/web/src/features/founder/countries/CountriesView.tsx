'use client';

import { Card, DataTable, EmptyState, KpiTile, Pill, SearchField, SegmentedControl, Select, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../shared';
import type { CountryList, CountryRow } from '../types';
import '../founder.css';
import './countries.css';

export interface CountryFilters {
  readonly q: string;
  readonly continent: 'AF' | 'AN' | 'AS' | 'EU' | 'NA' | 'OC' | 'SA' | null;
  readonly sale: 'on' | 'off' | null;
}

const CONTINENTS = ['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const;
const PROVIDER_NAMES: Record<string, string> = { stripe: 'Stripe', asaas: 'Asaas', pagarme: 'Pagar.me', mercadopago: 'Mercado Pago' };
export const providerName = (id: string) => PROVIDER_NAMES[id] ?? id;

/** Regional-indicator flag of an ISO 3166-1 code (decorative). */
export function flagOf(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** /founder/paises — filters live in the URL, so closing a country sheet returns to the same list. */
export function CountriesView({ data, filters }: { data: CountryList; filters: CountryFilters }) {
  const { t } = useApp();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(filters.q);

  const navigate = (next: Partial<CountryFilters>) => {
    const f = { ...filters, ...next };
    const sp = new URLSearchParams();
    if (f.q) sp.set('q', f.q);
    if (f.continent) sp.set('continente', f.continent.toLowerCase());
    if (f.sale) sp.set('vendas', f.sale === 'on' ? 'ligadas' : 'desligadas');
    const qs = sp.toString();
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };
  const qs = (() => {
    const sp = new URLSearchParams();
    if (filters.q) sp.set('q', filters.q);
    if (filters.continent) sp.set('continente', filters.continent.toLowerCase());
    if (filters.sale) sp.set('vendas', filters.sale === 'on' ? 'ligadas' : 'desligadas');
    return sp.toString();
  })();

  const configured = data.items.filter((c) => c.configured).length;
  const abroad = data.items.filter((c) => c.code !== 'BR').reduce((n, c) => n + c.organizations, 0);

  return (
    <div className="page">
      <TopBar title={t('countries.title')} subtitle={t('countries.subtitle')} actions={<FounderTopActions />} />
      <div className="founder-kpis">
        <KpiTile label={t('countries.kpi.onSale')} value={fmt.int(data.totals.onSale)} />
        <KpiTile label={t('countries.kpi.configured')} value={fmt.int(configured)} />
        <KpiTile label={t('countries.kpi.total')} value={fmt.int(data.totals.countries)} />
        <KpiTile label={t('countries.kpi.organizations')} value={fmt.int(abroad)} />
      </div>

      <Card>
        <div className="countries-filters" aria-busy={pending}>
          <form
            role="search"
            className="countries-filters__search"
            onSubmit={(e) => {
              e.preventDefault();
              navigate({ q: q.trim() });
            }}
          >
            <SearchField value={q} onValueChange={setQ} onSearch={(v) => navigate({ q: v.trim() })} placeholder={t('countries.search')} aria-label={t('countries.search')} />
          </form>
          <Select
            aria-label={t('countries.filter.continent')}
            value={filters.continent ?? 'all'}
            onValueChange={(v) => navigate({ continent: v === 'all' ? null : (v) })}
            options={[{ value: 'all', label: t('countries.filter.allContinents') }, ...CONTINENTS.map((c) => ({ value: c, label: t(`countries.continent.${c}` as MessageKey) }))]}
          />
          <SegmentedControl
            aria-label={t('countries.filter.sale')}
            value={filters.sale ?? 'all'}
            onValueChange={(v) => navigate({ sale: v === 'all' ? null : (v) })}
            options={[
              { value: 'all', label: t('countries.filter.all') },
              { value: 'on', label: t('countries.filter.on') },
              { value: 'off', label: t('countries.filter.off') },
            ]}
          />
        </div>
        {data.items.length === 0 ? (
          <EmptyState description={t('countries.none')} />
        ) : (
          <DataTable<CountryRow>
            caption={t('countries.title')}
            rows={data.items}
            rowKey={(c) => c.code}
            columns={[
              {
                key: 'country',
                header: t('countries.col.country'),
                cell: (c) => (
                  <Link href={`/founder/paises/${c.code.toLowerCase()}${qs ? `?${qs}` : ''}`} scroll={false} className="countries-name" aria-label={t('countries.open', { country: c.name })}>
                    <span aria-hidden="true" className="countries-flag">
                      {flagOf(c.code)}
                    </span>
                    <span>
                      <strong>{c.name}</strong>
                      <span className="muted small"> · {c.code}</span>
                    </span>
                  </Link>
                ),
              },
              { key: 'currency', header: t('countries.col.currency'), cell: (c) => c.currency },
              {
                key: 'sale',
                header: t('countries.col.sale'),
                cell: (c) => (
                  <span className="countries-sale">
                    <Pill tone={c.saleEnabled ? 'ok' : 'line'}>{c.saleEnabled ? t('countries.on') : t('countries.off')}</Pill>
                    {c.saleEnabled && c.launchedAt ? <span className="muted small">{t('countries.since', { date: fmt.date(c.launchedAt) })}</span> : null}
                  </span>
                ),
              },
              { key: 'providers', header: t('countries.col.providers'), hideOnMobile: true, cell: (c) => (c.subscriptionProviders.length ? c.subscriptionProviders.map(providerName).join(' · ') : '—') },
              { key: 'plans', header: t('countries.col.plans'), numeric: true, hideOnMobile: true, cell: (c) => fmt.int(c.pricedPlans) },
              { key: 'clinics', header: t('countries.col.clinics'), numeric: true, cell: (c) => fmt.int(c.organizations) },
              { key: 'subs', header: t('countries.col.subscriptions'), numeric: true, hideOnMobile: true, cell: (c) => fmt.int(c.activeSubscriptions) },
            ]}
          />
        )}
      </Card>
    </div>
  );
}
