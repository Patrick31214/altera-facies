import { EmptyState } from '@af/ui';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { PortalLedgerOverlay, PortalPayoutsOverlay, PortalTaxOverlay } from './PortalOverlays';
import { PortalView } from './PortalView';

async function notPartner() {
  const t = await getT();
  return <EmptyState size="roomy" title={t('partners.portal.title')} description={t('partners.portal.notPartner')} />;
}

/** /parceiro: the signed-in partner's portal (the API checks that the account owns a partner record). */
export async function PortalScreen() {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return notPartner();
  return <PortalView data={data} />;
}

export async function LedgerLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const first = await load(api.GET('/partner/ledger', { params: { query: { limit: 50 } } }));
  if (!first) return null;
  return <PortalLedgerOverlay mode={mode} first={first} />;
}

export async function PortalPayoutsLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return null;
  return <PortalPayoutsOverlay mode={mode} data={data} />;
}

export async function TaxLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return null;
  return <PortalTaxOverlay mode={mode} data={data} />;
}
