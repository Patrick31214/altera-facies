import type { Metadata } from 'next';
import { CountriesScreen } from '@/features/founder/countries/CountriesScreen/CountriesScreen';
import { countryFiltersOf } from '@/features/founder/countries/CountriesScreen/countryFiltersOf';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('countries.title') };
}

/** Build 4 — the Founder's Países section (filters live in the URL). */
export default async function FounderCountriesPage({ searchParams }: PageProps<'/founder/paises'>) {
  return <CountriesScreen filters={countryFiltersOf(await searchParams)} />;
}
