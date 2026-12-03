'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OutboxEntry } from '../outbox';
import { readBrowserEnv, type BrowserEnv } from '../platform';
import { loadPwaMessages, pwaMessagesPtBR, type PwaLocale, type PwaMessages } from './messages';

export interface PwaState {
  readonly online: boolean;
  readonly env: BrowserEnv;
  readonly registration: ServiceWorkerRegistration | null;
  /** A new version is installed and waiting (safe update flow). */
  readonly updateReady: boolean;
  readonly applyUpdate: () => void;
  readonly outbox: readonly OutboxEntry[];
  readonly syncing: boolean;
  readonly flush: () => Promise<void>;
  /** Removes personal data from the caches (call on sign-out). */
  readonly clearUserData: () => void;
  readonly messages: PwaMessages;
}

const Ctx = createContext<PwaState | null>(null);

// The outbox (IndexedDB) loads after the page is interactive: no route pays for it in its first load.
const outboxModule = () => import('../outbox');

export function usePwa(): PwaState {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePwa must be used inside <PwaProvider>');
  return v;
}

export interface PwaProviderProps {
  readonly locale: PwaLocale;
  /** The active locale's messages (e.g. passed by a server layout). Without it pt-BR is built in and en/es load on demand. */
  readonly messages?: PwaMessages;
  /** Path of the generated worker (default /sw.js); null disables registration (tests, dev pages). */
  readonly serviceWorkerUrl?: string | null;
  /** Called when a notification click asks the open tab to go somewhere (client-side navigation). */
  readonly onNavigate?: (url: string) => void;
  /** Unread count for the app badge. */
  readonly badgeCount?: number;
  readonly children: ReactNode;
}

export function PwaProvider({ locale, messages, serviceWorkerUrl = '/sw.js', onNavigate, badgeCount, children }: PwaProviderProps) {
  const [loaded, setLoaded] = useState<{ locale: PwaLocale; messages: PwaMessages } | null>(null);
  const needsLoad = !messages && locale !== 'pt-BR' && loaded?.locale !== locale;
  useEffect(() => {
    if (!needsLoad) return;
    let live = true;
    void loadPwaMessages(locale).then((m) => {
      if (live) setLoaded({ locale, messages: m });
    });
    return () => {
      live = false;
    };
  }, [needsLoad, locale]);
  const activeMessages =
    messages ?? (locale === 'pt-BR' ? pwaMessagesPtBR : loaded?.locale === locale ? loaded.messages : pwaMessagesPtBR);
  const [online, setOnline] = useState(true);
  const [env, setEnv] = useState<BrowserEnv>(() => readBrowserEnv());
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [syncing, setSyncing] = useState(false);
  const reloading = useRef(false);
  // Reload only after the person chose "Atualizar" (never when a first install claims the page).
  const updateRequested = useRef(false);
  const navigate = useRef(onNavigate);
  navigate.current = onNavigate;

  const refreshOutbox = useCallback(async () => {
    try {
      setOutbox(await (await outboxModule()).listOutbox());
    } catch {
      setOutbox([]);
    }
  }, []);

  const flush = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    try {
      await (await outboxModule()).flushOutbox();
    } catch {
      // stays queued
    } finally {
      setSyncing(false);
      await refreshOutbox();
    }
  }, [refreshOutbox]);

  useEffect(() => {
    setEnv(readBrowserEnv());
    setOnline(navigator.onLine);
    void refreshOutbox();
    const goOnline = () => {
      setOnline(true);
      void flush();
    };
    const goOffline = () => setOnline(false);
    const visible = () => {
      if (document.visibilityState === 'visible') void flush();
    };
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    document.addEventListener('visibilitychange', visible);
    let live = true;
    let off = () => {};
    void outboxModule()
      .then((m) => {
        if (live) off = m.onOutboxChange(() => void refreshOutbox());
      })
      .catch(() => undefined);
    return () => {
      live = false;
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      document.removeEventListener('visibilitychange', visible);
      off();
    };
  }, [flush, refreshOutbox]);

  useEffect(() => {
    if (!serviceWorkerUrl || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    const sw = navigator.serviceWorker;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type === 'NAVIGATE' && data.url) {
        const u = new URL(data.url);
        if (u.origin === window.location.origin) {
          if (navigate.current) navigate.current(u.pathname + u.search);
          else window.location.assign(u.toString());
        }
      }
      if (data?.type === 'OUTBOX_REPLAYED') void refreshOutbox();
    };
    const onController = () => {
      if (!updateRequested.current || reloading.current) return;
      reloading.current = true;
      window.location.reload();
    };
    sw.addEventListener('message', onMessage);
    sw.addEventListener('controllerchange', onController);
    void sw
      .register(serviceWorkerUrl, { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        if (cancelled) return;
        setRegistration(reg);
        if (reg.waiting && sw.controller) setUpdateReady(true);
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          next?.addEventListener('statechange', () => {
            // Only an update (not the first install) waits for the person.
            if (next.state === 'installed' && sw.controller) setUpdateReady(true);
          });
        });
        // Check for updates when the app comes back to the foreground.
        const check = () => document.visibilityState === 'visible' && void reg.update().catch(() => undefined);
        document.addEventListener('visibilitychange', check);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      sw.removeEventListener('message', onMessage);
      sw.removeEventListener('controllerchange', onController);
    };
  }, [serviceWorkerUrl, refreshOutbox]);

  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (badgeCount === undefined) return;
    if (badgeCount > 0) void nav.setAppBadge?.(badgeCount).catch(() => undefined);
    else void nav.clearAppBadge?.().catch(() => undefined);
  }, [badgeCount]);

  const value = useMemo<PwaState>(
    () => ({
      online,
      env,
      registration,
      updateReady,
      applyUpdate: () => {
        if (!registration?.waiting) return;
        updateRequested.current = true;
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      },
      outbox,
      syncing,
      flush,
      clearUserData: () => navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_USER_DATA' }),
      messages: activeMessages,
    }),
    [online, env, registration, updateReady, outbox, syncing, flush, activeMessages],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
