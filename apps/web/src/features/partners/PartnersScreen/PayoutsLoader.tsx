import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PayoutsOverlay } from '../PartnerOverlays';
import { type PAYOUT_STATUSES } from './shared';

export async function PayoutsLoader({ mode, status }: { mode: 'intercepted' | 'page'; status: (typeof PAYOUT_STATUSES)[number] | null }) {
  const api = await serverApi();
  const first = await load(api.GET('/founder/payouts', { params: { query: { limit: 50, ...(status ? { status } : {}) } } }));
  if (!first) notFound();
  return <PayoutsOverlay key={status ?? 'all'} mode={mode} first={first} status={status} />;
}
