'use client';

import type { paths } from '@af/sdk';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';

type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;
export type CountrySummary = Get<'/countries'>['items'][number];
export type CountryDetail = Get<'/countries/{countryCode}'>;

// Reference data never changes during a session: one request per country per tab.
const listCache = new Map<string, Promise<readonly CountrySummary[]>>();
const detailCache = new Map<string, Promise<CountryDetail>>();

/** Every country (localized names), for country selects. */
export function useCountryList(): readonly CountrySummary[] | null {
  const { call } = useApi();
  const [items, setItems] = useState<readonly CountrySummary[] | null>(null);
  useEffect(() => {
    let alive = true;
    const key = document.documentElement.lang || 'pt-BR';
    let p = listCache.get(key);
    if (!p) {
      p = call((api) => api.GET('/countries')).then((r) => r.items);
      listCache.set(key, p);
      p.catch(() => listCache.delete(key));
    }
    p.then((v) => alive && setItems(v)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [call]);
  return items;
}

/** One country's formats: tax-ID types, address layout, regions, phone example, currency. */
export function useCountryDetail(code: string | null): CountryDetail | null {
  const { call } = useApi();
  const [detail, setDetail] = useState<{ code: string; data: CountryDetail } | null>(null);
  useEffect(() => {
    if (!code) return;
    let alive = true;
    const key = `${document.documentElement.lang || 'pt-BR'}:${code}`;
    let p = detailCache.get(key);
    if (!p) {
      p = call((api) => api.GET('/countries/{countryCode}', { params: { path: { countryCode: code } } }));
      detailCache.set(key, p);
      p.catch(() => detailCache.delete(key));
    }
    p.then((v) => alive && setDetail({ code, data: v })).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [call, code]);
  return detail && detail.code === code ? detail.data : null;
}
