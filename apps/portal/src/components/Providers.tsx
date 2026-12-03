'use client';

import { OfflineBanner, PwaProvider, UpdateBanner, usePwa, type PwaMessages } from '@af/pwa/react';
import { NacreProvider, type UiMessages } from '@af/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import type { Locale, Messages } from '@/i18n';
import type { ClinicLink, PortalSession } from '@/lib/patient';
import { csrfToken, PortalProvider } from '@/lib/portal';

/**
 * The portal's providers: the design system (catalog, links, the clinic's time zone, toasts),
 * the portal context (language, session, clinic, API) and the PWA shell (law 20: service
 * worker, offline state always visible, safe updates, push clicks that navigate in-app).
 */
export function Providers({
  locale,
  messages,
  uiCatalog,
  pwaMessages,
  session,
  patient,
  children,
}: {
  locale: Locale;
  messages: Messages;
  uiCatalog: UiMessages;
  pwaMessages: PwaMessages;
  session: PortalSession | null;
  patient: ClinicLink | null;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <NacreProvider locale={locale} catalog={uiCatalog} linkComponent={Link} timeZone={patient?.clinic.timeZone ?? 'America/Sao_Paulo'}>
      <PortalProvider locale={locale} messages={messages} session={session} patient={patient}>
        <PwaProvider messages={pwaMessages} onNavigate={(url) => router.push(url)}>
          <UpdateBanner />
          <OfflineBanner />
          <OfflineDataGuard accountId={session?.accountId ?? null} />
          {session && <SessionKeeper />}
          {session && <NotificationReadMarker />}
          {children}
        </PwaProvider>
      </PortalProvider>
    </NacreProvider>
  );
}

const LAST_ACCOUNT_KEY = 'af-portal-offline-account';

/**
 * Offline copies (pages, API answers) belong to one person: on sign-out, or when someone else
 * signs in on this device, they are removed before anything else can read them (law 17).
 */
function OfflineDataGuard({ accountId }: { accountId: string | null }) {
  const { clearUserData } = usePwa();
  useEffect(() => {
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_ACCOUNT_KEY);
    } catch {
      return;
    }
    if (last && last !== accountId) {
      clearUserData();
      void import('@af/pwa/offline-store').then((m) => m.clearOfflineData()).catch(() => undefined);
    }
    try {
      if (accountId) localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
      else localStorage.removeItem(LAST_ACCOUNT_KEY);
    } catch {
      /* storage unavailable: nothing was kept either */
    }
  }, [accountId, clearUserData]);
  return null;
}

const ROTATE_CHECK_KEY = 'af-portal-session-check';
const ROTATE_CHECK_EVERY_MS = 10 * 60_000;

/**
 * Session rotation happens here, in the browser (the only place that can store the new cookie):
 * at most every ten minutes, the session is read with rotate=true and the API replaces the
 * token when it is old enough.
 */
function SessionKeeper() {
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      let last = 0;
      try {
        last = Number(sessionStorage.getItem(ROTATE_CHECK_KEY) ?? 0);
      } catch {
        /* no storage: check every time the page becomes visible */
      }
      if (Date.now() - last < ROTATE_CHECK_EVERY_MS) return;
      try {
        sessionStorage.setItem(ROTATE_CHECK_KEY, String(Date.now()));
      } catch {
        /* ignore */
      }
      void fetch('/v1/portal/session?rotate=true', { credentials: 'include', cache: 'no-store' }).catch(() => undefined);
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  return null;
}

/** A page opened from a push notification (`?notificacao=<id>`) marks that notification read. */
function NotificationReadMarker() {
  useEffect(() => {
    const id = new URL(window.location.href).searchParams.get('notificacao');
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) return;
    const csrf = csrfToken();
    void fetch('/v1/portal/notifications/read', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) },
      body: JSON.stringify({ ids: [id] }),
    }).catch(() => undefined);
  }, []);
  return null;
}
