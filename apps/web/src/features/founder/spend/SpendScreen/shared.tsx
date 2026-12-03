import { load, type serverApi } from '@/lib/api/server';

export type Api = Awaited<ReturnType<typeof serverApi>>;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Organization names for the filters and limits (the newest 200; others still show by id from the URL). */
export async function organizationNames(api: Api): Promise<Record<string, string>> {
  const res = await load(api.GET('/founder/organizations', { params: { query: { limit: 200 } } }));
  return Object.fromEntries((res?.items ?? []).map((o) => [o.id, o.name]));
}
