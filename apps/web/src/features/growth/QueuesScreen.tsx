import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { can } from '@/lib/permissions';
import { NewQueueItemOverlay, QueueSettingsOverlay } from './QueueOverlays';
import { getT } from '@/lib/locale';
import { QueuesView, type QueueName, type QueuesParams } from './QueuesView';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const QUEUES: readonly QueueName[] = [
  'lead_contact',
  'demo_follow_up',
  'trial_follow_up',
  'waitlist_invite',
  'custom',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function queuesParamsOf(sp: SP): QueuesParams {
  const queue = one(sp.fila);
  const item = one(sp.item);
  return {
    queue: (QUEUES as readonly string[]).includes(queue) ? (queue as QueueName) : null,
    mine: one(sp.meus) === '1',
    breached: one(sp.vencidos) === '1',
    item: UUID.test(item) ? item : null,
  };
}

/** /founder/agentes/filas: work queues with SLAs; agents see their own items, managers see everyone's. */
export async function QueuesScreen({ params }: { params: QueuesParams }) {
  const t = await getT();
  const api = await serverApi();
  const data = await load(
    api.GET('/founder/queues', {
      params: {
        query: {
          limit: 50,
          status: 'open',
          ...(params.queue ? { queue: params.queue } : {}),
          ...(params.mine ? { mine: true } : {}),
          ...(params.breached ? { breached: true } : {}),
        },
      },
    }),
  );
  if (!data) {
    return (
      <div className="page">
        <TopBar title={t('growth.queues.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <QueuesView first={data} params={params} />;
}

const P = { kind: 'platform' } as const;

/** /founder/agentes/filas/novo — whoever manages queues assigns a work item to an active agent. */
export async function NewQueueItemLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const session = await requireSession();
  if (!can(session, 'platform.queue.manage', P)) notFound();
  const api = await serverApi();
  const agents = can(session, 'platform.agent.read', P) ? await load(api.GET('/founder/agents')) : null;
  return <NewQueueItemOverlay mode={mode} agents={agents?.items.filter((a) => a.status === 'active').map((a) => ({ userId: a.userId, name: a.name })) ?? []} />;
}

/** /founder/agentes/filas/prazos — the queues' deadlines and escalation. */
export async function QueueSettingsLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const settings = await load(api.GET('/founder/queues/settings'));
  if (!settings) notFound();
  return <QueueSettingsOverlay mode={mode} settings={settings} />;
}
