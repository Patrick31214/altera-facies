import { load, serverApi } from '@/lib/api/server';
import { PortalLedgerOverlay } from '../PortalOverlays';

export async function LedgerLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const first = await load(api.GET('/partner/ledger', { params: { query: { limit: 50 } } }));
  if (!first) return null;
  return <PortalLedgerOverlay mode={mode} first={first} />;
}
