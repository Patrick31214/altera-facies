import { CountriesScreen } from '@/features/founder/countries/CountriesScreen/CountriesScreen';
import { CountryOverlayLoader } from '@/features/founder/countries/CountriesScreen/CountryOverlayLoader';
import { countryFiltersOf } from '@/features/founder/countries/CountriesScreen/countryFiltersOf';
import { countryTabOf } from '@/features/founder/countries/CountriesScreen/countryTabOf';

/** A country opened directly: the countries list with its sheet over it. */
export default async function FounderCountryPage({ params, searchParams }: PageProps<'/founder/paises/[countryCode]'>) {
  const { countryCode } = await params;
  const sp = await searchParams;
  return (
    <>
      <CountriesScreen filters={countryFiltersOf(sp)} />
      <CountryOverlayLoader mode="page" countryCode={countryCode} tab={countryTabOf(sp.aba)} />
    </>
  );
}
