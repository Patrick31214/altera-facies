'use client';

import { useEffect } from 'react';
import type { AnalyticsType } from '@/lib/analytics';
import { utmFrom } from '@/lib/waitlist';
import { flushAnalytics, initAnalytics, track } from '@/lib/track';

const TRACKED = new Set<AnalyticsType>(['cta_click', 'video_play']);

/** Page view plus clicks on elements marked data-track; nothing at all when tracking is refused. */
export function Analytics({ country, locale }: { country: string; locale: string }) {
  useEffect(() => {
    const utm = utmFrom(location.search);
    if (!initAnalytics({ country, locale, ...(utm ? { utm: utm as Record<string, string> } : {}) })) return;
    track('pageview');
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest('[data-track]');
      const type = el?.getAttribute('data-track') as AnalyticsType | null;
      if (type && TRACKED.has(type)) track(type);
    };
    const onHide = () => flushAnalytics();
    document.addEventListener('click', onClick);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('click', onClick);
      window.removeEventListener('pagehide', onHide);
      flushAnalytics();
    };
  }, [country, locale]);
  return null;
}
