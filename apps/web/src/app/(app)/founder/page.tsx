import type { Metadata } from 'next';
import { OverviewView } from '@/features/founder/overview/OverviewView';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.overview.meta') };
}

/** Screen 19: Founder · overview (MRR, clinics, churn, ticket, spend under control; Build 4: by country and currency). */
export default async function FounderOverviewPage({ searchParams }: PageProps<'/founder'>) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.pais) ? sp.pais[0] : sp.pais;
  const country = raw && /^[A-Za-z]{2}$/.test(raw) ? raw.toUpperCase() : undefined;
  const api = await serverApi();
  const [data, network] = await Promise.all([
    load(api.GET('/founder/overview', { params: { query: country ? { country } : {} } })),
    load(api.GET('/founder/overview/network', { params: { query: country ? { country } : {} } })),
  ]);
  return <OverviewView data={data} network={network} />;
}
