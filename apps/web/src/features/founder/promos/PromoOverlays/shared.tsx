import { load, type serverApi } from '@/lib/api/server';
import type { PromoCode } from '../../types';

export type Api = Awaited<ReturnType<typeof serverApi>>;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every usable promo code (current view), for the link form. */
export async function currentCodes(api: Api): Promise<PromoCode[]> {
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
