'use client';

import { NacreProvider } from '@af/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Locale } from '@/i18n';
import { ApiProvider } from '@/lib/api/client';
import { AppContextProvider } from '@/lib/app-context';
import type { Session, TenantSelection } from '@/lib/session';
import { OverlayRefresher } from './overlay/RouteOverlay';

export function Providers({
  locale,
  session,
  selection,
  timeZone,
  children,
}: {
  locale: Locale;
  session: Session | null;
  selection: TenantSelection;
  timeZone: string;
  children: ReactNode;
}) {
  return (
    <NacreProvider locale={locale} linkComponent={Link} timeZone={timeZone}>
      <AppContextProvider session={session} selection={selection} locale={locale}>
        <ApiProvider>
          <OverlayRefresher />
          {children}
        </ApiProvider>
      </AppContextProvider>
    </NacreProvider>
  );
}
