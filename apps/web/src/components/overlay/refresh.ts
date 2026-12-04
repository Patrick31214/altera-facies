'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';

// A refresh requested by an overlay runs after the navigation that closed it. Kept apart from
// RouteOverlay so the root layout does not load the dialog and sheet code (first-load budget).
let refreshPending = false;

export function requestRefreshAfterClose(): void {
  refreshPending = true;
}

/** Mounted once in the app layout: refreshes server data after an overlay closed with a save. */
export function OverlayRefresher() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (refreshPending) {
      refreshPending = false;
      router.refresh();
    }
  }, [pathname, router]);
  return null;
}
