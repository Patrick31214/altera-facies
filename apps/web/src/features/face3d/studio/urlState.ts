'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Overlay state in the URL (law 11): every Studio overlay (point form, structure details, phone sheets) has its
 * own URL through a search parameter, so the browser's back button closes it, a reload reopens it, and closing
 * returns to exactly the same page state (the Studio itself never unmounts).
 */

/** The value of `key` in a query string, or null. */
export function readParam(search: string, key: string): string | null {
  return new URLSearchParams(search).get(key);
}

/** `href` with `key` set to `value` (or removed when null); other parameters and the hash are kept. */
export function withParam(href: string, key: string, value: string | null): string {
  const url = new URL(href, 'http://local');
  if (value === null) url.searchParams.delete(key);
  else url.searchParams.set(key, value);
  const origin = /^[a-z][a-z0-9+.-]*:/i.test(href) ? url.origin : '';
  return `${origin}${url.pathname}${url.search}${url.hash}`;
}

const EVENT = 'af:url-param';
const MARK = '__afOverlay';
/** Keys whose overlay is going back in history right now (history.back() is asynchronous). */
const closing = new Set<string>();

function subscribe(onChange: () => void) {
  const onPop = () => {
    closing.clear();
    onChange();
  };
  window.addEventListener('popstate', onPop);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onPop);
    window.removeEventListener(EVENT, onChange);
  };
}

/** [value, open(value), close()] for one search parameter. */
export function useUrlParam(key: string): [string | null, (value: string) => void, () => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => readParam(window.location.search, key),
    () => null,
  );
  const open = useCallback(
    (next: string) => {
      closing.delete(key);
      const href = withParam(window.location.href, key, next);
      const state = (window.history.state ?? {}) as Record<string, unknown>;
      if (readParam(window.location.search, key) !== null && state[MARK] === key) {
        window.history.replaceState(state, '', href);
      } else {
        window.history.pushState({ ...state, [MARK]: key }, '', href);
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  const close = useCallback(() => {
    if (readParam(window.location.search, key) === null || closing.has(key)) return;
    const state = (window.history.state ?? {}) as Record<string, unknown>;
    if (state[MARK] === key) {
      // Opened here: going back restores the previous entry exactly (scroll included). Closing twice before
      // the browser has gone back must not go back twice.
      closing.add(key);
      window.history.back();
      return;
    }
    // Opened from a shared link or a reload: drop the parameter in place.
    const { [MARK]: _mark, ...rest } = state;
    window.history.replaceState(rest, '', withParam(window.location.href, key, null));
    window.dispatchEvent(new Event(EVENT));
  }, [key]);
  return [value, open, close];
}
