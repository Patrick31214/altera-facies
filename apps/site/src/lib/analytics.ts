/**
 * First-party, privacy-friendly analytics: aggregated events posted to our own API. No cookies,
 * no third-party trackers, no personal data; a random per-tab session id lives in sessionStorage.
 * Nothing is sent when the browser asks not to be tracked (Do Not Track or Global Privacy Control).
 */
export type AnalyticsType = 'pageview' | 'cta_click' | 'video_play' | 'form_start' | 'form_submit';

export interface AnalyticsEvent {
  type: AnalyticsType;
  path: string;
  country: string;
  locale: string;
  referrer?: string;
  utm?: Record<string, string>;
  sessionId: string;
}

export const MAX_BATCH = 20;

export interface Batcher {
  push(e: AnalyticsEvent): void;
  flush(): void;
  pending(): number;
}

/** Collects events and sends them in batches of at most MAX_BATCH, after `delayMs` of quiet or on flush. */
export function createBatcher(send: (events: AnalyticsEvent[]) => void, opts: { delayMs?: number; schedule?: (fn: () => void, ms: number) => unknown; cancel?: (h: unknown) => void } = {}): Batcher {
  const delay = opts.delayMs ?? 2000;
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = opts.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const queue: AnalyticsEvent[] = [];
  let timer: unknown = null;
  const flush = () => {
    if (timer !== null) cancel(timer);
    timer = null;
    while (queue.length) send(queue.splice(0, MAX_BATCH));
  };
  return {
    push(e) {
      queue.push(e);
      if (queue.length >= MAX_BATCH) {
        flush();
        return;
      }
      if (timer !== null) cancel(timer);
      timer = schedule(flush, delay);
    },
    flush,
    pending: () => queue.length,
  };
}

/** Whether the browser asked not to be tracked. */
export function trackingRefused(nav: { doNotTrack?: string | null; globalPrivacyControl?: boolean } | undefined, win?: { doNotTrack?: string | null }): boolean {
  if (!nav) return true;
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || nav.doNotTrack === 'yes' || win?.doNotTrack === '1';
}

/** A random, non-identifying session id (no cookies; dies with the tab). */
export function newSessionId(random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 16; i++) s += Math.floor(random() * 36).toString(36);
  return s;
}

/** Only the referrer's origin is kept (never the full URL with its query). */
export function referrerOrigin(ref: string, ownOrigin: string): string | undefined {
  try {
    const u = new URL(ref);
    return u.origin === ownOrigin ? undefined : u.origin;
  } catch {
    return undefined;
  }
}
