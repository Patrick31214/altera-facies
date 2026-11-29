import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import type { PromoCode } from '../types';
import { PromoCodeOverlay } from './PromoCodeOverlay';
import { PromoLinkOverlay } from './PromoLinkOverlay';

type Api = Awaited<ReturnType<typeof serverApi>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every usable promo code (current view), for the link form. */
async function currentCodes(api: Api): Promise<PromoCode[]> {
  const out: PromoCode[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await load(api.GET('/founder/promo-codes', { params: { query: { view: 'current', limit: 200, ...(cursor ? { cursor } : {}) } } }));
    if (!res) break;
    out.push(...res.items);
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return out;
}

export async function PromoCodeOverlayLoader({ mode, parentHref, promoCodeId }: { mode: 'intercepted' | 'page'; parentHref: string; promoCodeId?: string }) {
  const api = await serverApi();
  const [plans, code] = await Promise.all([
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    promoCodeId && UUID.test(promoCodeId) ? load(api.GET('/founder/promo-codes/{promoCodeId}', { params: { path: { promoCodeId } } })) : Promise.resolve(null),
  ]);
  if (promoCodeId && !code) notFound();
  return <PromoCodeOverlay key={code?.id ?? 'new'} mode={mode} parentHref={parentHref} code={code} plans={plans?.items ?? []} />;
}

export async function PromoLinkOverlayLoader({ mode, parentHref, codeId }: { mode: 'intercepted' | 'page'; parentHref: string; codeId: string | null }) {
  const api = await serverApi();
  const [codes, plans] = await Promise.all([currentCodes(api), load(api.GET('/founder/plans', { params: { query: { view: 'all' } } }))]);
  return <PromoLinkOverlay mode={mode} parentHref={parentHref} codes={codes} plans={plans?.items ?? []} initialCodeId={codeId} />;
}
