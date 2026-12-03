import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PayoutOverlay } from '../PartnerOverlays';
import { UUID } from './shared';

export async function PayoutLoader({ mode, payoutId }: { mode: 'intercepted' | 'page'; payoutId: string }) {
  if (!UUID.test(payoutId)) notFound();
  const api = await serverApi();
  const data = await load(api.GET('/founder/payouts/{payoutId}', { params: { path: { payoutId } } }));
  if (!data) notFound();
  return <PayoutOverlay key={payoutId} mode={mode} data={data} />;
}
