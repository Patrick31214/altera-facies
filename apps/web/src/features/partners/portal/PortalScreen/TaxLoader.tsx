import { load, serverApi } from '@/lib/api/server';
import { PortalTaxOverlay } from '../PortalOverlays';

export async function TaxLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return null;
  return <PortalTaxOverlay mode={mode} data={data} />;
}
