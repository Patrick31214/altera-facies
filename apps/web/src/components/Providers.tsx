'use client';

import { NacreProvider } from '@af/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Locale, Messages } from '@/i18n';
import { ApiProvider } from '@/lib/api/client';
import { AppContextProvider } from '@/lib/app-context';
import type { Session, TenantSelection } from '@/lib/session';
import { OverlayRefresher } from './overlay/RouteOverlay';
// Build 2: the PWA shell (service worker, offline state, realtime)
import { PwaShell } from '@/features/platform/PwaShell';

export function Providers({
  locale,
  messages,
  session,
  selection,
  timeZone,
  children,
}: {
  locale: Locale;
  messages: Messages;
  session: Session | null;
  selection: TenantSelection;
  timeZone: string;
  children: ReactNode;
}) {
  return (
    <NacreProvider locale={locale} linkComponent={Link} timeZone={timeZone}>
      <AppContextProvider session={session} selection={selection} locale={locale} messages={messages}>
        <ApiProvider>
          <OverlayRefresher />
          <PwaShell>{children}</PwaShell>
        </ApiProvider>
      </AppContextProvider>
    </NacreProvider>
  );
}
