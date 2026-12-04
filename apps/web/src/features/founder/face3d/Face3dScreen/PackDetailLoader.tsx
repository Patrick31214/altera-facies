import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PackDetailOverlay } from '../PackDetail';

export async function PackDetailLoader({ mode, packId }: { mode: 'intercepted' | 'page'; packId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(packId)) notFound();
  const api = await serverApi();
  const pack = await load(api.GET('/founder/face-packs/{packId}', { params: { path: { packId } } }));
  if (!pack) notFound();
  return <PackDetailOverlay mode={mode} pack={pack} />;
}
