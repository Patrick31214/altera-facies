import { CountryOverlayLoader } from '@/features/founder/countries/CountriesScreen/CountryOverlayLoader';
import { countryTabOf } from '@/features/founder/countries/CountriesScreen/countryTabOf';

export default async function InterceptedFounderCountry({ params, searchParams }: PageProps<'/founder/paises/[countryCode]'>) {
  const { countryCode } = await params;
  return <CountryOverlayLoader mode="intercepted" countryCode={countryCode} tab={countryTabOf((await searchParams).aba)} />;
}
