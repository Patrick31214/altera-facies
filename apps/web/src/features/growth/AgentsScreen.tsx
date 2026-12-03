import { EmptyState, TopBar } from '@af/ui';
import { notFound, redirect } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import type { Agent } from '../founder/types';
import { AgentOverlay } from './AgentOverlay';
import { AgentsView, type AgentsTab } from './AgentsView';
import { TemporaryAccessOverlay } from './TemporaryAccessOverlay';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const TABS: readonly AgentsTab[] = ['agentes', 'equipe', 'clinicas'];

export interface AgentsParams {
  readonly tab: AgentsTab;
  readonly country: string | null;
}

export function agentsParamsOf(sp: SP): AgentsParams {
  const tab = one(sp.aba);
  const country = one(sp.pais).toUpperCase();
  return {
    tab: (TABS as readonly string[]).includes(tab) ? (tab as AgentsTab) : 'agentes',
    country: /^[A-Z]{2}$/.test(country) ? country : null,
  };
}

const P = { kind: 'platform' } as const;

/** /founder/agentes (screen 17): agents with demo accounts, the platform team's hierarchy and temporary access. */
export async function AgentsScreen({ params }: { params: AgentsParams }) {
  const session = await requireSession();
  // A sales agent without the team view works from the pipeline.
  if (!can(session, 'platform.agent.read', P)) {
    if (can(session, 'sales.lead.work', P)) redirect('/founder/agentes/leads');
  }
  const t = await getT();
  const api = await serverApi();
  const [agents, hierarchy, temporary, orgs] = await Promise.all([
    load(api.GET('/founder/agents')),
    load(api.GET('/founder/agents/hierarchy')),
    can(session, 'team.member.read', P) ? load(api.GET('/founder/temporary-access')) : Promise.resolve(null),
    params.tab === 'clinicas' && can(session, 'platform.organization.read', P)
      ? load(api.GET('/founder/organizations', { params: { query: { limit: 100 } } }))
      : Promise.resolve(null),
  ]);
  if (!agents || !hierarchy) {
    return (
      <div className="page">
        <TopBar title={t('growth.agents.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return (
    <AgentsView
      params={params}
      agents={agents}
      hierarchy={hierarchy}
      temporary={temporary}
      organizations={orgs}
    />
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function monthRange(now = new Date()): { from: string; to: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) };
}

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

/** /founder/agentes/acesso-temporario: create a link and see the temporary accesses. */
export async function TemporaryAccessLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [catalog, list] = await Promise.all([
    load(api.GET('/team/permissions')),
    load(api.GET('/founder/temporary-access')),
  ]);
  if (!catalog) notFound();
  return <TemporaryAccessOverlay mode={mode} catalog={catalog.items} list={list?.items ?? []} />;
}
