import { AgentOverlayLoader } from '@/features/growth/AgentsScreen/AgentOverlayLoader';

export default function InterceptedFounderNewAgent() {
  return <AgentOverlayLoader mode="intercepted" userId={null} />;
}
