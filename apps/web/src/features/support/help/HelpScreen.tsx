import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';
import { ArticleOverlay } from './ArticleOverlay';
import { HelpView } from './HelpView';
import { NewTicketOverlay } from './NewTicketOverlay';
import { TicketOverlay } from './TicketOverlay';

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export interface HelpParams {
  readonly q: string;
  readonly categoryId: string | null;
}

export function helpParamsOf(sp: SearchParams): HelpParams {
  const q = first(sp.q).trim().slice(0, 200);
  const tema = first(sp.tema);
  return { q, categoryId: /^[0-9a-f-]{36}$/i.test(tema) ? tema : null };
}

/** /ajuda: search the help center, the guided tour, and the clinic's own tickets. */
export async function HelpScreen({ params = { q: '', categoryId: null } }: { params?: HelpParams }) {
  const api = await serverApi();
  const locale = await getLocale();
  const [articles, tour, tickets] = await Promise.all([
    load(api.GET('/help/articles', { params: { query: { locale, ...(params.q ? { q: params.q } : {}), ...(params.categoryId ? { categoryId: params.categoryId } : {}) } } })),
    load(api.GET('/help/tour', { params: { query: {} } })),
    load(api.GET('/org/support/tickets', { params: { query: { limit: 50 } } })),
  ]);
  if (!articles) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('support.help.title')} actions={<ClinicTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <HelpView articles={articles} tour={tour} tickets={tickets} params={params} />;
}

export async function NewTicketLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const cats = await load(api.GET('/org/support/categories'));
  if (!cats) notFound();
  return <NewTicketOverlay mode={mode} categories={cats.items} />;
}

export async function TicketLoader({ mode, ticketId }: { mode: 'intercepted' | 'page'; ticketId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(ticketId)) notFound();
  const api = await serverApi();
  const ticket = await load(api.GET('/org/support/tickets/{ticketId}', { params: { path: { ticketId } } }));
  if (!ticket) notFound();
  return <TicketOverlay mode={mode} ticket={ticket} />;
}

export async function ArticleLoader({ mode, slug }: { mode: 'intercepted' | 'page'; slug: string }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) notFound();
  const api = await serverApi();
  const locale = await getLocale();
  const article = await load(api.GET('/help/articles/{slug}', { params: { path: { slug }, query: { locale } } }));
  if (!article) notFound();
  return <ArticleOverlay mode={mode} article={article} requestedLocale={locale} />;
}
