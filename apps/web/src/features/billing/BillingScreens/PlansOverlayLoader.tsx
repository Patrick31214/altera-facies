import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PlansOverlay } from '../BillingOverlays';

export async function PlansOverlayLoader({ mode, referralCode }: { mode: 'intercepted' | 'page'; referralCode: string | null }) {
  const api = await serverApi();
  const [offers, status] = await Promise.all([load(api.GET('/org/billing/plans')), load(api.GET('/org/billing/subscription'))]);
  if (!offers) notFound();
  return <PlansOverlay mode={mode} offers={offers} current={status?.subscription ?? null} referralCode={referralCode} />;
}
