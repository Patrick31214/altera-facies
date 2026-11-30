import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { DeskView as DeskViewComponent } from './DeskView';
import { KbEditorOverlay, KbListOverlay } from './KbOverlays';
import { MacrosOverlay } from './MacrosOverlay';
import { SettingsOverlay } from './SettingsOverlay';

import { deskParamsOf, viewSlug, type DeskParams } from './params';

export { deskParamsOf, viewSlug, type DeskParams };

/** /founder/suporte (screen 18): the queue, the selected conversation and the team's numbers. */
export async function DeskScreen({ params }: { params: DeskParams }) {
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
  return <DeskViewComponent overview={overview} list={list} ticket={ticket} macros={macros?.items ?? []} params={params} />;
}

export async function SettingsLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [settings, overview] = await Promise.all([load(api.GET('/founder/support/settings')), load(api.GET('/founder/support'))]);
  if (!settings || !overview) notFound();
  return <SettingsOverlay mode={mode} settings={settings} team={overview.team} />;
}

export async function MacrosLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [macros, settings] = await Promise.all([load(api.GET('/founder/support/macros', { params: { query: {} } })), load(api.GET('/founder/support/settings'))]);
  if (!macros) notFound();
  return <MacrosOverlay mode={mode} macros={macros.items} categories={settings?.categories ?? []} />;
}

export async function KbListLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [list, settings] = await Promise.all([load(api.GET('/founder/help/articles', { params: { query: {} } })), load(api.GET('/founder/support/settings'))]);
  if (!list) notFound();
  return <KbListOverlay mode={mode} articles={list.items} categories={settings?.categories ?? []} />;
}

export async function KbEditorLoader({ mode, articleId }: { mode: 'intercepted' | 'page'; articleId: string }) {
  const api = await serverApi();
  const settings = await load(api.GET('/founder/support/settings'));
  if (articleId === 'novo') return <KbEditorOverlay mode={mode} article={null} categories={settings?.categories ?? []} />;
  if (!/^[0-9a-f-]{36}$/i.test(articleId)) notFound();
  const article = await load(api.GET('/founder/help/articles/{articleId}', { params: { path: { articleId } } }));
  if (!article) notFound();
  return <KbEditorOverlay key={article.id} mode={mode} article={article} categories={settings?.categories ?? []} />;
}
