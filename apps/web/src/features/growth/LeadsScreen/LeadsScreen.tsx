import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import type { LeadPage } from '../../founder/types';
import { LeadsView, type LeadsParams } from '../LeadsView';
import { LEAD_STAGES, type LeadStage } from '../stages';
import { P } from './shared';

/** /founder/agentes/leads: the pipeline as a board (a column per stage) or a list; agents see only their own leads. */
export async function LeadsScreen({ params }: { params: LeadsParams }) {
  const t = await getT();
  const session = await requireSession();
  const api = await serverApi();
  const query = {
    ...(params.owner ? { ownerUserId: params.owner } : {}),
    ...(params.country ? { countryCode: params.country } : {}),
  };
  let columns: Partial<Record<LeadStage, LeadPage>> | null = null;
  let list: LeadPage | null = null;
  if (params.view === 'quadro') {
    const pages = await Promise.all(
      LEAD_STAGES.map((stage) =>
        load(api.GET('/founder/leads', { params: { query: { ...query, stage, limit: 30 } } })),
      ),
    );
    if (pages.every(Boolean)) columns = Object.fromEntries(LEAD_STAGES.map((s, i) => [s, pages[i]!]));
  } else {
    list = await load(
      api.GET('/founder/leads', {
        params: { query: { ...query, ...(params.stage ? { stage: params.stage } : {}), limit: 50 } },
      }),
    );
  }
  if (!columns && !list) {
    return (
      <div className="page">
        <TopBar title={t('growth.leads.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  const agents = can(session, 'platform.agent.read', P) ? await load(api.GET('/founder/agents')) : null;
  return (
    <LeadsView
      params={params}
      columns={columns}
      list={list}
      agents={agents?.items.map((a) => ({ userId: a.userId, name: a.name })) ?? []}
    />
  );
}
