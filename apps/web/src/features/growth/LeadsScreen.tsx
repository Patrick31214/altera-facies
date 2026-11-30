import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { ApiError, load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import type { LeadDetail, LeadPage } from '../founder/types';
import { LeadOverlay, NewLeadOverlay } from './LeadOverlay';
import { LeadsView, type LeadsParams } from './LeadsView';
import { LEAD_STAGES, type LeadStage } from './stages';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const P = { kind: 'platform' } as const;

export function leadsParamsOf(sp: SP): LeadsParams {
  const view = one(sp.vista);
  const owner = one(sp.dono);
  const country = one(sp.pais).toUpperCase();
  const stage = one(sp.etapa);
  return {
    view: view === 'lista' ? 'lista' : 'quadro',
    owner: owner === 'me' || owner === 'none' || UUID.test(owner) ? owner : null,
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    stage: (LEAD_STAGES as readonly string[]).includes(stage) ? (stage as LeadStage) : null,
  };
}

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

/** One lead's sheet (/founder/agentes/leads/[leadId]). */
export async function LeadOverlayLoader({ mode, leadId }: { mode: 'intercepted' | 'page'; leadId: string }) {
  if (!UUID.test(leadId)) notFound();
  const session = await requireSession();
  const api = await serverApi();
  let data: LeadDetail | null = null;
  try {
    data = await load(api.GET('/founder/leads/{leadId}', { params: { path: { leadId } } }));
  } catch (error) {
    if (!(error instanceof ApiError && error.code === 'validation_failed')) throw error;
  }
  if (!data) notFound();
  const [agents, plans] = await Promise.all([
    can(session, 'platform.lead.manage', P) && can(session, 'platform.agent.read', P)
      ? load(api.GET('/founder/agents'))
      : Promise.resolve(null),
    can(session, 'platform.organization.manage', P) && can(session, 'platform.plan.read', P)
      ? load(api.GET('/founder/plans'))
      : Promise.resolve(null),
  ]);
  return (
    <LeadOverlay
      mode={mode}
      data={data}
      agents={
        agents?.items.filter((a) => a.status === 'active').map((a) => ({ userId: a.userId, name: a.name })) ??
        []
      }
      plans={
        plans?.items
          .filter((p) => p.status === 'active' && !p.deleted)
          .map((p) => ({ id: p.id, name: p.name })) ?? []
      }
    />
  );
}

/** /founder/agentes/leads/novo */
export async function NewLeadLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const session = await requireSession();
  const api = await serverApi();
  const agents =
    can(session, 'platform.lead.manage', P) && can(session, 'platform.agent.read', P)
      ? await load(api.GET('/founder/agents'))
      : null;
  return (
    <NewLeadOverlay
      mode={mode}
      agents={
        agents?.items.filter((a) => a.status === 'active').map((a) => ({ userId: a.userId, name: a.name })) ??
        []
      }
    />
  );
}
