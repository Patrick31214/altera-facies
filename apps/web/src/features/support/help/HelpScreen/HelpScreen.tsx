import { EmptyState, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';
import { HelpView } from '../HelpView';
import type { HelpParams } from './shared';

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
