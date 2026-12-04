import { EmptyState, TopBar } from '@af/ui';
import { redirect } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import { AgentsView } from '../AgentsView';
import { type AgentsParams, P } from './shared';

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
