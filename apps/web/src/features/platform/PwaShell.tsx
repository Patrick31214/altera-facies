'use client';

import { OfflineBanner, PwaProvider, UpdateBanner, usePwa, type PwaMessages } from '@af/pwa/react';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import { RealtimeProvider } from '@/lib/realtime';

/**
 * The PWA shell of the web app (law 20): service worker, offline state always visible, safe
 * updates, the app badge and the realtime connection. Notification clicks navigate in-app.
 */
export function PwaShell({ messages, children }: { messages?: PwaMessages; children: ReactNode }) {
  const { locale, session } = useApp();
  const router = useRouter();
  const signedIn = session?.state === 'active';
  return (
    <PwaProvider locale={locale} messages={messages} onNavigate={(url) => router.push(url)}>
      <UpdateBanner />
      <OfflineBanner />
      <OfflineDataGuard userId={signedIn ? (session?.user.id ?? null) : null} />
      <RealtimeProvider enabled={signedIn}>
        {signedIn && <NotificationReadMarker />}
        {children}
      </RealtimeProvider>
    </PwaProvider>
  );
}

const LAST_USER_KEY = 'af-offline-user';

/**
 * Offline copies (pages, API data, IndexedDB) belong to one person: on sign-out, or when someone
 * else signs in on this device, they are removed before anything else can read them.
 */
function OfflineDataGuard({ userId }: { userId: string | null }) {
  const { clearUserData } = usePwa();
  useEffect(() => {
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_USER_KEY);
    } catch {
      return;
    }
    if (last && last !== userId) {
      clearUserData();
      void import('@af/pwa/offline-store').then((m) => m.clearOfflineData()).catch(() => undefined);
    }
    try {
      if (userId) localStorage.setItem(LAST_USER_KEY, userId);
      else localStorage.removeItem(LAST_USER_KEY);
    } catch {
      /* storage unavailable: nothing was kept either */
    }
  }, [userId, clearUserData]);
  return null;
}

/** A page opened from a notification (`?notificacao=<id>`) marks it read. */
function NotificationReadMarker() {
  useEffect(() => {
    const id = new URL(window.location.href).searchParams.get('notificacao');
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) return;
    const csrf = document.cookie.split('; ').find((c) => c.startsWith('af_csrf=') || c.startsWith('__Host-af_csrf='))?.split('=')[1];
    void fetch(`/v1/notifications/${id}/read`, { method: 'POST', headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}) }, body: '{}' }).catch(() => undefined);
  }, []);
  return null;
}
