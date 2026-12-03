import { createBatcher, newSessionId, referrerOrigin, trackingRefused, type AnalyticsType, type Batcher } from './analytics';

/** Browser side of the first-party analytics (one batcher per page load). */
let batcher: Batcher | null = null;
let context: { country: string; locale: string; utm?: Record<string, string> } | null = null;

function send(events: unknown[]) {
  void fetch('/v1/public/analytics', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }) }).catch(() => undefined);
}

function sessionId(): string {
  try {
    let id = sessionStorage.getItem('af-site-sid');
    if (!id) {
      id = newSessionId();
      sessionStorage.setItem('af-site-sid', id);
    }
    return id;
  } catch {
    return newSessionId();
  }
}

export function initAnalytics(ctx: { country: string; locale: string; utm?: Record<string, string> }): boolean {
  context = ctx;
  if (trackingRefused(navigator, window as Window & { doNotTrack?: string | null })) return false;
  batcher ??= createBatcher(send);
  return true;
}

export function track(type: AnalyticsType): void {
  if (!batcher || !context) return;
  const ref = referrerOrigin(document.referrer, location.origin);
  batcher.push({ type, path: location.pathname, country: context.country, locale: context.locale, sessionId: sessionId(), ...(ref ? { referrer: ref } : {}), ...(context.utm ? { utm: context.utm } : {}) });
}

export function flushAnalytics(): void {
  batcher?.flush();
}
