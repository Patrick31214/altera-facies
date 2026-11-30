import { AgentOverlayLoader } from '@/features/growth/AgentsScreen';

export default function InterceptedFounderNewAgent() {
  return <AgentOverlayLoader mode="intercepted" userId={null} />;
}
