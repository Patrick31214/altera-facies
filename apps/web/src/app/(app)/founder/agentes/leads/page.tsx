import type { Metadata } from 'next';
import { LeadsScreen } from '@/features/growth/LeadsScreen/LeadsScreen';
import { leadsParamsOf } from '@/features/growth/LeadsScreen/leadsParamsOf';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('growth.leads.title') };
}

/** Build 4 — the lead pipeline (view and filters in the URL). */
export default async function FounderLeadsPage({ searchParams }: PageProps<'/founder/agentes/leads'>) {
  return <LeadsScreen params={leadsParamsOf(await searchParams)} />;
}
