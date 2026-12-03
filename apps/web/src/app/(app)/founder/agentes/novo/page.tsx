import { AgentOverlayLoader, AgentsScreen, agentsParamsOf } from '@/features/growth/AgentsScreen';

/** The new-agent sheet opened directly: the agents page with the sheet over it. */
export default async function FounderNewAgentPage({ searchParams }: PageProps<'/founder/agentes/novo'>) {
  return (
    <>
      <AgentsScreen params={agentsParamsOf(await searchParams)} />
      <AgentOverlayLoader mode="page" userId={null} />
    </>
  );
}
