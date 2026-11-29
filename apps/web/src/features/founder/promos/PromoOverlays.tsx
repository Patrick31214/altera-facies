import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import type { PromoCode } from '../types';
import { PromoCodeOverlay } from './PromoCodeOverlay';
import { PromoLinkOverlay } from './PromoLinkOverlay';

type Api = Awaited<ReturnType<typeof serverApi>>;

/**
 * Finds one promo code. The API lists codes by view with keyset paging and has no single-code
 * endpoint, so this walks the pages (200 per page) of each view until it finds the id.
 */
async function findPromoCode(api: Api, id: string): Promise<PromoCode | null> {
  for (const view of ['current', 'archived', 'deleted'] as const) {
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const res = await load(api.GET('/founder/promo-codes', { params: { query: { view, limit: 200, ...(cursor ? { cursor } : {}) } } }));
      if (!res) return null;
      const hit = res.items.find((c) => c.id === id);
      if (hit) return hit;
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
  }
  return null;
}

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
    promoCodeId ? findPromoCode(api, promoCodeId) : Promise.resolve(null),
  ]);
  if (promoCodeId && !code) notFound();
  return <PromoCodeOverlay key={code?.id ?? 'new'} mode={mode} parentHref={parentHref} code={code} plans={plans?.items ?? []} />;
}

export async function PromoLinkOverlayLoader({ mode, parentHref, codeId }: { mode: 'intercepted' | 'page'; parentHref: string; codeId: string | null }) {
  const api = await serverApi();
  const [codes, plans] = await Promise.all([currentCodes(api), load(api.GET('/founder/plans', { params: { query: { view: 'all' } } }))]);
  return <PromoLinkOverlay mode={mode} parentHref={parentHref} codes={codes} plans={plans?.items ?? []} initialCodeId={codeId} />;
}
