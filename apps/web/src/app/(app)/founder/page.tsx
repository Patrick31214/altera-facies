import type { Metadata } from 'next';
import { OverviewView } from '@/features/founder/overview/OverviewView';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.overview.meta') };
}

/** Screen 19: Founder · overview (MRR, clinics, churn, ticket, spend under control). */
export default async function FounderOverviewPage() {
  const api = await serverApi();
  const data = await load(api.GET('/founder/overview'));
  return <OverviewView data={data} />;
}
