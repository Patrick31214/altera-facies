import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PAYOUT_STATUSES = ['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled'] as const;

export async function forbidden() {
  const t = await getT();
  return (
    <div className="page">
      <TopBar title={t('partners.title')} actions={<FounderTopActions />} />
      <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
    </div>
  );
}

export async function activeRules() {
  const api = await serverApi();
  return (await load(api.GET('/founder/commission-rules', { params: { query: { view: 'active' } } })))?.items ?? [];
}
