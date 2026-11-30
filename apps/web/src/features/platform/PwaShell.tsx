'use client';

import { OfflineBanner, PwaProvider, UpdateBanner } from '@af/pwa/react';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import { RealtimeProvider } from '@/lib/realtime';

/**
 * The PWA shell of the web app (law 20): service worker, offline state always visible, safe
 * updates, the app badge and the realtime connection. Notification clicks navigate in-app.
 */
export function PwaShell({ children }: { children: ReactNode }) {
  const { locale, session } = useApp();
  const router = useRouter();
  const signedIn = session?.state === 'active';
  return (
    <PwaProvider locale={locale} onNavigate={(url) => router.push(url)}>
      <UpdateBanner />
      <OfflineBanner />
      <RealtimeProvider enabled={signedIn}>
        {signedIn && <NotificationReadMarker />}
        {children}
      </RealtimeProvider>
    </PwaProvider>
  );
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
