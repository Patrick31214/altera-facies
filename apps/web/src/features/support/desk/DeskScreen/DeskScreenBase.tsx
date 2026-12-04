import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import type { ComponentType } from 'react';
import type { DeskView as DeskViewComponent } from '../DeskView';
import type { DeskParams } from '../params';


/** /founder/suporte (screen 18): the queue, the selected conversation and the team's numbers. */
export async function renderDeskScreen(View: ComponentType<Parameters<typeof DeskViewComponent>[0]>, { params }: { params: DeskParams }) {
  const api = await serverApi();
  const [overview, list, ticket, macros] = await Promise.all([
    load(api.GET('/founder/support')),
    load(api.GET('/founder/support/tickets', { params: { query: { view: params.view, limit: 50, ...(params.channel ? { channel: params.channel } : {}), ...(params.q ? { q: params.q } : {}) } } })),
    params.ticketId ? load(api.GET('/founder/support/tickets/{ticketId}', { params: { path: { ticketId: params.ticketId } } })) : Promise.resolve(null),
    load(api.GET('/founder/support/macros', { params: { query: {} } })),
  ]);
  if (!overview || !list) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('support.desk.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <View overview={overview} list={list} ticket={ticket} macros={macros?.items ?? []} params={params} />;
}
