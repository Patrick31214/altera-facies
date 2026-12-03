'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useRef } from 'react';
import { withParam } from './patient';

/**
 * An overlay with its own URL (law 11): `?foto=<id>`, `?avisos=1`… Opening adds a history entry
 * (the browser's back button closes it); the page underneath stays mounted, so closing returns
 * exactly where the patient was (scroll, list position). Uses the native history API, which the
 * Next router follows without asking the server for the page again.
 */
export function useParamOverlay(key: string) {
  const params = useSearchParams();
  const pathname = usePathname();
  const pushed = useRef(false);
  const value = params.get(key);
  const open = useCallback(
    (v = '1') => {
      pushed.current = true;
      window.history.pushState(null, '', withParam(pathname, window.location.search, key, v));
    },
    [key, pathname],
  );
  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      // Opened from a shared link or a reload: remove the parameter in place.
      window.history.replaceState(null, '', withParam(pathname, window.location.search, key, null));
    }
  }, [key, pathname]);
  return { value, open, close };
}
