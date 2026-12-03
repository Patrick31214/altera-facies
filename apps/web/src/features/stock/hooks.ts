'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';

/** Today's date (YYYY-MM-DD) in the person's time zone, fixed for the life of the view. */
export function useToday(): string {
  const { session } = useApp();
  const timeZone = session?.user.timeZone;
  const [today] = useState(() =>
    new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date()),
  );
  return today;
}

/** The URL state of /estoque: tab and filters live in the query so closing an overlay returns here. */
export function useStockUrl() {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const setUrl = useCallback(
    (next: Record<string, string | null>) => {
      const p = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(next)) {
        if (v) p.set(k, v);
        else p.delete(k);
      }
      const q = p.toString();
      router.replace(`/estoque${q ? `?${q}` : ''}`, { scroll: false });
    },
    [params, router],
  );
  return { params, setUrl, atHome: pathname === '/estoque', query: params.toString() };
}

/**
 * Loads data for `key`, and again whenever the page comes back to /estoque (an overlay over it
 * saved something: overlays only refresh server data, so client lists reload themselves).
 */
export function useLoaded<T>(key: string, atHome: boolean, load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const run = useEffectEvent(load);
  const loadedFor = useRef<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!atHome && loadedFor.current === key) return;
    loadedFor.current = key;
    let live = true;
    run().then(
      (r) => {
        if (!live) return;
        setData(r);
        setFailed(false);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [key, atHome, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, failed, reload };
}

/** A keyset-paged list with the same reload rule as `useLoaded`. */
export function usePaged<T>(
  key: string,
  atHome: boolean,
  page: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const first = useLoaded(key, atHome, () => page(null));
  // Pages added by "load more" belong to one first page: a fresh first page drops them.
  const [extra, setExtra] = useState<{ base: unknown; items: T[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const current = extra && first.data && extra.base === first.data ? extra : null;
  const cursor = current ? current.cursor : (first.data?.nextCursor ?? null);
  const more = async () => {
    if (!cursor || !first.data) return;
    const base = first.data;
    setLoadingMore(true);
    try {
      const r = await page(cursor);
      setExtra((prev) => ({
        base,
        items: [...(prev && prev.base === base ? prev.items : []), ...r.items],
        cursor: r.nextCursor,
      }));
    } finally {
      setLoadingMore(false);
    }
  };
  const rows = first.data ? [...first.data.items, ...(current?.items ?? [])] : null;
  return { rows, cursor, more, loadingMore, failed: first.failed, reload: first.reload };
}
