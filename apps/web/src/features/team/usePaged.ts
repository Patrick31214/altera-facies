'use client';

import { useState } from 'react';

interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/**
 * Keyset paging on top of a server-rendered first page: "Carregar mais" appends the next pages
 * fetched in the browser. A new first page (filters changed, data refreshed) starts over.
 */
export function usePaged<T>(first: Page<T>, fetchPage: (cursor: string) => Promise<Page<T>>) {
  const [state, setState] = useState({
    first,
    items: [] as readonly T[],
    cursor: first.nextCursor,
    loading: false,
    error: null as unknown,
  });
  const current =
    state.first === first
      ? state
      : {
          first,
          items: [] as readonly T[],
          cursor: first.nextCursor,
          loading: false,
          error: null as unknown,
        };
  if (current !== state) setState(current);

  const loadMore = async () => {
    if (!current.cursor || current.loading) return;
    const cursor = current.cursor;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const page = await fetchPage(cursor);
      setState((s) =>
        s.first === first
          ? { ...s, items: [...s.items, ...page.items], cursor: page.nextCursor, loading: false }
          : s,
      );
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error }));
    }
  };

  return {
    rows: [...first.items, ...current.items],
    nextCursor: current.cursor,
    loadingMore: current.loading,
    error: current.error,
    loadMore,
  };
}
