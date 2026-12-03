import { load, requireSession, serverApi } from '@/lib/api/server';
import { can } from '@/lib/permissions';
import { NewLeadOverlay } from '../LeadOverlay';
import { P } from './shared';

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
