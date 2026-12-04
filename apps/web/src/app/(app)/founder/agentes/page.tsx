import type { Metadata } from 'next';
import { AgentsScreen } from '@/features/growth/AgentsScreen/AgentsScreen';
import { agentsParamsOf } from '@/features/growth/AgentsScreen/agentsParamsOf';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('growth.agents.title') };
}

/** Build 4 — screen 17: agents, the platform team and temporary access (tab and country in the URL). */
export default async function FounderAgentsPage({ searchParams }: PageProps<'/founder/agentes'>) {
  return <AgentsScreen params={agentsParamsOf(await searchParams)} />;
}
