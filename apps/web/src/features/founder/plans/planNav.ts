'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * After a change the plans screen moves to another URL (another view or plan) and must show fresh
 * server data. The refresh runs once that navigation has committed (see usePendingRefresh), never in
 * the same tick as the navigation. From an intercepted overlay, the overlay is closed first
 * (history back, so the @modal slot returns to its default) and the navigation follows.
 */
let refreshAfterNavigation = false;
let hrefAfterBack: string | null = null;

export function navigateAfterChange(router: ReturnType<typeof useRouter>, href: string): void {
  refreshAfterNavigation = true;
  router.replace(href, { scroll: false });
}

export function navigateAfterClosing(router: ReturnType<typeof useRouter>, href: string): void {
  hrefAfterBack = href;
  router.back();
}

/** Mounted by the plans screen: runs the pending navigation or refresh after the URL changed. */
export function usePendingRefresh(urlKey: string): void {
  const router = useRouter();
  useEffect(() => {
    if (hrefAfterBack) {
      const href = hrefAfterBack;
      hrefAfterBack = null;
      navigateAfterChange(router, href);
    } else if (refreshAfterNavigation) {
      refreshAfterNavigation = false;
      router.refresh();
    }
  }, [urlKey, router]);
}

export type PlansViewKey = 'atuais' | 'arquivados' | 'lixeira';

export function plansHref(view: PlansViewKey, planId?: string | null): string {
  const q = new URLSearchParams();
  if (view !== 'atuais') q.set('vista', view);
  if (planId) q.set('plano', planId);
  const s = q.toString();
  return s ? `/founder/planos?${s}` : '/founder/planos';
}
