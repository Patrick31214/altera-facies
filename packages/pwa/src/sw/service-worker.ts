/// <reference lib="webworker" />
import { openOutbox, replayOutbox, SYNC_TAG } from '../outbox-core';
import { notificationUrl, parsePushPayload } from '../push-payload';

/**
 * The service worker of apps/web and apps/portal (law 20).
 *
 * - Offline app shell: the offline page and icons are precached; pages are network-first with
 *   the last good copy as fallback, then the offline page.
 * - Caches: hashed build assets cache-first (immutable); fonts cache-first; images
 *   stale-while-revalidate; a short allow-list of API reads (today's agenda, the open patient
 *   record, Emergency Assist protocols…) network-first with the cached copy offline.
 * - Outbox: mutations queued offline are replayed with Background Sync (or, where the browser has
 *   none — iOS — when the page is back online), each with its Idempotency-Key.
 * - Push: shows the notification and opens the exact place on click; sets the app badge.
 * - Share target: photos shared to the app wait in a cache for /compartilhar.
 * - Safe update flow: a new worker waits until the page asks it to take over (no half-updated tabs).
 * - Sign-out clears every cached copy of personal data.
 */
declare const self: ServiceWorkerGlobalScope;
declare const __AF_SW__: { version: string; app: 'web' | 'portal'; offlineApi: string[]; precache: string[] };

const VERSION = __AF_SW__.version;
const SHELL = `af-shell-${VERSION}`;
const ASSETS = 'af-assets-v1';
const IMAGES = 'af-images-v1';
const PAGES = 'af-pages-v1';
const DATA = 'af-data-v1';
const SHARE = 'af-share-v1';
const OFFLINE_URL = '/offline';
const OFFLINE_API = __AF_SW__.offlineApi.map((p) => new RegExp(p));
const KEEP = new Set([SHELL, ASSETS, IMAGES, PAGES, DATA, SHARE]);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE_URL, ...__AF_SW__.precache])));
  // No skipWaiting here: the page decides when to switch (safe update flow).
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (!KEEP.has(key)) await caches.delete(key);
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (data?.type === 'SKIP_WAITING') void self.skipWaiting();
  if (data?.type === 'CLEAR_USER_DATA') event.waitUntil(Promise.all([caches.delete(PAGES), caches.delete(DATA), caches.delete(SHARE)]));
  if (data?.type === 'REPLAY_OUTBOX') event.waitUntil(replay());
  if (data?.type === 'VERSION') event.ports[0]?.postMessage({ version: VERSION });
});

async function networkFirst(request: Request, cacheName: string, preload?: Promise<Response | undefined>): Promise<Response> {
  const cache = await caches.open(cacheName);
  try {
    const response = (await preload) ?? (await fetch(request));
    if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('x-af-offline', '1');
      return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
    }
    throw new Error('offline');
  }
}

async function cacheFirst(request: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request: Request, cacheName: string, event: FetchEvent): Promise<Response> {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  const refresh = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => hit ?? Response.error());
  event.waitUntil(refresh.then(() => undefined));
  return hit ?? refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.method === 'POST' && url.pathname === '/compartilhar') {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirst(request, PAGES, event.preloadResponse as Promise<Response | undefined>).catch(async () => (await caches.match(OFFLINE_URL)) ?? Response.error()),
    );
    return;
  }
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/fonts/')) {
    event.respondWith(cacheFirst(request, ASSETS));
    return;
  }
  if (url.pathname.startsWith('/pwa/') || url.pathname === '/logo.svg' || url.pathname === '/logo-dark.svg') {
    event.respondWith(cacheFirst(request, SHELL));
    return;
  }
  if (url.pathname.startsWith('/v1/files/')) {
    // Signed URLs expire; cache by path + variant only, so an open record keeps its photos offline.
    const key = new Request(`${url.origin}${url.pathname}?v=${url.searchParams.get('v') ?? 'original'}`);
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) await (await caches.open(IMAGES)).put(key, response.clone());
          return response;
        })
        .catch(async () => (await caches.match(key)) ?? Response.error()),
    );
    return;
  }
  if (url.pathname.startsWith('/v1/') && OFFLINE_API.some((re) => re.test(url.pathname + url.search))) {
    event.respondWith(networkFirst(request, DATA).catch(() => new Response(JSON.stringify({ error: { code: 'service_unavailable', message: 'offline', details: { offline: true }, requestId: '' } }), { status: 503, headers: { 'content-type': 'application/json', 'x-af-offline': '1' } })));
    return;
  }
  if (request.destination === 'image') {
    event.respondWith(staleWhileRevalidate(request, IMAGES, event));
  }
});

// ── Outbox ─────────────────────────────────────────────────────────────────────────
async function replay(): Promise<void> {
  const db = await openOutbox(indexedDB);
  const result = await replayOutbox(db, fetch.bind(self));
  db.close();
  for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'OUTBOX_REPLAYED', ...result });
}

self.addEventListener('sync', (event: Event) => {
  const e = event as Event & { tag: string; waitUntil(p: Promise<unknown>): void };
  if (e.tag === SYNC_TAG) e.waitUntil(replay());
});

// ── Push ───────────────────────────────────────────────────────────────────────────
self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event.data?.text());
  if (!payload) return;
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(payload.title, {
        body: payload.body,
        tag: payload.tag,
        icon: '/pwa/icon-192.png',
        badge: '/pwa/badge-96.png',
        data: { id: payload.id, link: payload.link },
        requireInteraction: payload.urgent,
        renotify: payload.urgent,
        lang: 'pt-BR',
      } as NotificationOptions);
      const nav = self.navigator as unknown as { setAppBadge?: (n?: number) => Promise<void> };
      if (nav.setAppBadge) await nav.setAppBadge(payload.badge).catch(() => undefined);
      for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'PUSH_RECEIVED', id: payload.id });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data as { id?: string; link?: string } | null;
  const target = notificationUrl({ id: data?.id ?? '', link: data?.link ?? '/' }, self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) {
        await existing.focus();
        existing.postMessage({ type: 'NAVIGATE', url: target });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

self.addEventListener('pushsubscriptionchange', (event: Event) => {
  // The browser rotated the subscription: tell open pages to re-register it.
  const e = event as Event & { waitUntil(p: Promise<unknown>): void };
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' }))));
});

// ── Share target ───────────────────────────────────────────────────────────────────
async function receiveShare(request: Request): Promise<Response> {
  const form = await request.formData();
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const cache = await caches.open(SHARE);
  const files = form.getAll('files').filter((f): f is File => typeof f !== 'string').slice(0, 10);
  let i = 0;
  for (const f of files) {
    await cache.put(new Request(`/__share/${id}/${i++}`), new Response(f, { headers: { 'content-type': f.type, 'x-file-name': encodeURIComponent(f.name) } }));
  }
  const text = [form.get('title'), form.get('text')].filter((v): v is string => typeof v === 'string' && v.length > 0).join('\n');
  if (text) await cache.put(new Request(`/__share/${id}/text`), new Response(text, { headers: { 'content-type': 'text/plain' } }));
  return Response.redirect(`/compartilhar?id=${id}&n=${files.length}`, 303);
}
