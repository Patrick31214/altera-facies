import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { CountriesView, type CountryFilters } from '../CountriesView';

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
