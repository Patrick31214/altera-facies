import { load, serverApi } from '@/lib/api/server';
import { PortalPayoutsOverlay } from '../PortalOverlays';

export async function PortalPayoutsLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return null;
  return <PortalPayoutsOverlay mode={mode} data={data} />;
}
