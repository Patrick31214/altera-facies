import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { ApiError, load, serverApi } from '@/lib/api/server';
import type { FounderCountry } from '../types';
import { getT } from '@/lib/locale';
import { CountriesView, type CountryFilters } from './CountriesView';
import { CountryOverlay, type CountryTab } from './CountryOverlay';

const CONTINENTS = ['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const;
type Continent = (typeof CONTINENTS)[number];

export function countryFiltersOf(sp: Record<string, string | string[] | undefined>): CountryFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const continent = one(sp.continente).toUpperCase();
  const sale = one(sp.vendas);
  return {
    q: one(sp.q).slice(0, 80),
    continent: (CONTINENTS as readonly string[]).includes(continent) ? (continent as Continent) : null,
    sale: sale === 'ligadas' ? 'on' : sale === 'desligadas' ? 'off' : null,
  };
}

/** /founder/paises: every country of the catalog with its sale switch, currency, providers and clinics. */
export async function CountriesScreen({ filters = { q: '', continent: null, sale: null } }: { filters?: CountryFilters }) {
  const api = await serverApi();
  const data = await load(
    api.GET('/founder/countries', {
      params: { query: { ...(filters.q ? { q: filters.q } : {}), ...(filters.continent ? { continent: filters.continent } : {}), ...(filters.sale ? { sale: filters.sale } : {}) } },
    }),
  );
  if (!data) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('countries.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <CountriesView data={data} filters={filters} />;
}

const TABS: readonly CountryTab[] = ['vendas', 'idioma', 'pagamentos', 'precos', 'uso', 'formatos'];

export function countryTabOf(v: string | string[] | undefined): CountryTab {
  const s = Array.isArray(v) ? v[0] : v;
  return (TABS as readonly string[]).includes(s ?? '') ? (s as CountryTab) : 'vendas';
}

/** Loads one country for its sheet (/founder/paises/[countryCode]). */
export async function CountryOverlayLoader({ mode, countryCode, tab }: { mode: 'intercepted' | 'page'; countryCode: string; tab: CountryTab }) {
  if (!/^[A-Za-z]{2}$/.test(countryCode)) notFound();
  const api = await serverApi();
  let data: Awaited<ReturnType<typeof load<FounderCountry>>> = null;
  try {
    data = await load(api.GET('/founder/countries/{countryCode}', { params: { path: { countryCode: countryCode.toUpperCase() } } }));
  } catch (error) {
    // A code that is not an ISO 3166-1 country is simply not found.
    if (!(error instanceof ApiError && error.code === 'validation_failed')) throw error;
  }
  if (!data) notFound();
  return <CountryOverlay mode={mode} data={data} tab={tab} />;
}
