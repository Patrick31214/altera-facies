import { AgentOverlayLoader } from '@/features/growth/AgentsScreen/AgentOverlayLoader';
import { AgentsScreen } from '@/features/growth/AgentsScreen/AgentsScreen';
import { agentsParamsOf } from '@/features/growth/AgentsScreen/agentsParamsOf';

/** An agent opened directly: the agents page with the agent's sheet over it. */
export default async function FounderAgentPage({
  params,
  searchParams,
}: PageProps<'/founder/agentes/perfil/[userId]'>) {
  const { userId } = await params;
  return (
    <>
      <AgentsScreen params={agentsParamsOf(await searchParams)} />
      <AgentOverlayLoader mode="page" userId={userId} />
    </>
  );
}
