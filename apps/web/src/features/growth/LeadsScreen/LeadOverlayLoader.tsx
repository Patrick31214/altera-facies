import { notFound } from 'next/navigation';
import { ApiError, load, requireSession, serverApi } from '@/lib/api/server';
import { can } from '@/lib/permissions';
import type { LeadDetail } from '../../founder/types';
import { LeadOverlay } from '../LeadOverlay';
import { UUID, P } from './shared';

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
