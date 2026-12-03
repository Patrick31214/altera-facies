import { AgentOverlayLoader } from '@/features/growth/AgentsScreen/AgentOverlayLoader';

export default async function InterceptedFounderAgent({
  params,
}: PageProps<'/founder/agentes/perfil/[userId]'>) {
  const { userId } = await params;
  return <AgentOverlayLoader mode="intercepted" userId={userId} />;
}
