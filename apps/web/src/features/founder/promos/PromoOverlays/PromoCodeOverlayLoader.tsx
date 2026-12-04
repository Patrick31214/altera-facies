import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PromoCodeOverlay } from '../PromoCodeOverlay';
import { UUID } from './shared';

export async function PromoCodeOverlayLoader({ mode, parentHref, promoCodeId }: { mode: 'intercepted' | 'page'; parentHref: string; promoCodeId?: string }) {
  const api = await serverApi();
  const [plans, code] = await Promise.all([
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    promoCodeId && UUID.test(promoCodeId) ? load(api.GET('/founder/promo-codes/{promoCodeId}', { params: { path: { promoCodeId } } })) : Promise.resolve(null),
  ]);
  if (promoCodeId && !code) notFound();
  return <PromoCodeOverlay key={code?.id ?? 'new'} mode={mode} parentHref={parentHref} code={code} plans={plans?.items ?? []} />;
}
