import { AgentOverlayLoader } from '@/features/growth/AgentsScreen/AgentOverlayLoader';
import { AgentsScreen } from '@/features/growth/AgentsScreen/AgentsScreen';
import { agentsParamsOf } from '@/features/growth/AgentsScreen/agentsParamsOf';

/** The new-agent sheet opened directly: the agents page with the sheet over it. */
export default async function FounderNewAgentPage({ searchParams }: PageProps<'/founder/agentes/novo'>) {
  return (
    <>
      <AgentsScreen params={agentsParamsOf(await searchParams)} />
      <AgentOverlayLoader mode="page" userId={null} />
    </>
  );
}
