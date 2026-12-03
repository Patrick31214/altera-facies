import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import type { ComponentType } from 'react';
import type { PromotionsView, CodesView } from './PromotionsView';

export function codesViewOf(v: string | string[] | undefined): CodesView {
  return v === 'arquivados' || v === 'lixeira' ? v : 'atuais';
}

/** Loads /founder/promocoes: codes (by view), links, redemptions and plan names. */
export async function renderPromotionsScreen(View: ComponentType<Parameters<typeof PromotionsView>[0]>, { codesView = 'atuais', linksTrash = false }: { codesView?: CodesView; linksTrash?: boolean }) {
  const api = await serverApi();
  const view = codesView === 'lixeira' ? 'deleted' : codesView === 'arquivados' ? 'archived' : 'current';
  const [codes, links, redemptions, plans] = await Promise.all([
    load(api.GET('/founder/promo-codes', { params: { query: { view, limit: 50 } } })),
    load(api.GET('/founder/promo-links', { params: { query: { includeDeleted: true } } })),
    load(api.GET('/founder/redemptions', { params: { query: { limit: 50 } } })),
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
  ]);
  if (!codes || !links || !redemptions) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.promos.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <View codesView={codesView} linksTrash={linksTrash} codes={codes} links={links.items} redemptions={redemptions} plans={plans?.items ?? []} />;
}
