import { notFound } from 'next/navigation';
import { ApiError, load, serverApi } from '@/lib/api/server';
import type { FounderCountry } from '../../types';
import { CountryOverlay, type CountryTab } from '../CountryOverlay';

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
