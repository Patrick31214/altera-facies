import { notFound } from 'next/navigation';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { can } from '@/lib/permissions';
import { LeadImportOverlay } from '../LeadImportOverlay';
import { P } from './shared';

/** /founder/agentes/leads/importar — only who manages leads imports them (the server enforces it). */
export async function LeadImportLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const session = await requireSession();
  if (!can(session, 'platform.lead.manage', P)) notFound();
  const api = await serverApi();
  const agents = can(session, 'platform.agent.read', P) ? await load(api.GET('/founder/agents')) : null;
  return <LeadImportOverlay mode={mode} agents={agents?.items.filter((a) => a.status === 'active').map((a) => ({ userId: a.userId, name: a.name })) ?? []} />;
}
