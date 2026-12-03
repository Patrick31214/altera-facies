'use client';

import type { PwaMessages } from '@af/pwa/react';
import { NacreProvider, type UiMessages } from '@af/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Locale, Messages } from '@/i18n';
import { ApiProvider } from '@/lib/api/client';
import { AppContextProvider } from '@/lib/app-context';
import type { Session, TenantSelection } from '@/lib/session';
import { OverlayRefresher } from './overlay/refresh';
// Build 2: the PWA shell (service worker, offline state, realtime)
import { PwaShell } from '@/features/platform/PwaShell';

export function Providers({
  locale,
  messages,
  uiCatalog,
  pwaMessages,
  session,
  selection,
  timeZone,
  children,
}: {
  locale: Locale;
  messages: Messages;
  /** The design system's catalog for `locale` (from the server layout: only this language ships). */
  uiCatalog: UiMessages;
  /** The PWA parts' messages for `locale` (from the server layout). */
  pwaMessages: PwaMessages;
  session: Session | null;
  selection: TenantSelection;
  timeZone: string;
  children: ReactNode;
}) {
  return (
    <NacreProvider locale={locale} catalog={uiCatalog} linkComponent={Link} timeZone={timeZone}>
      <AppContextProvider session={session} selection={selection} locale={locale} messages={messages}>
        <ApiProvider>
          <OverlayRefresher />
          <PwaShell messages={pwaMessages}>{children}</PwaShell>
        </ApiProvider>
      </AppContextProvider>
    </NacreProvider>
  );
}
