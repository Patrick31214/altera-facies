import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import type { Agent } from '../../founder/types';
import { AgentOverlay } from '../AgentOverlay';
import { UUID, monthRange } from './shared';

/** One agent's sheet (/founder/agentes/perfil/[userId]) or the new-agent sheet (/founder/agentes/novo). */
export async function AgentOverlayLoader({
  mode,
  userId,
}: {
  mode: 'intercepted' | 'page';
  userId: string | null;
}) {
  if (userId !== null && !UUID.test(userId)) notFound();
  const api = await serverApi();
  const range = monthRange();
  const [agents, hierarchy, perf] = await Promise.all([
    load(api.GET('/founder/agents')),
    load(api.GET('/founder/agents/hierarchy')),
    userId
      ? load(api.GET('/founder/agents/performance', { params: { query: range } }))
      : Promise.resolve(null),
  ]);
  if (!agents || !hierarchy) notFound();
  let agent: Agent | null = null;
  if (userId) {
    agent = agents.items.find((a) => a.userId === userId) ?? null;
    if (!agent) notFound();
  }
  const performance = agent ? (perf?.agents.find((p) => p.agentId === agent.id) ?? null) : null;
  return (
    <AgentOverlay
      mode={mode}
      agent={agent}
      agents={agents.items}
      team={hierarchy.items}
      performance={performance}
      period={range}
    />
  );
}
