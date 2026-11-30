import '@af/ui/styles.css';
import './app.css';
import { BRAND_NAME } from '@af/config/brand';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { getSession, tenantSelection } from '@/lib/api/server';
import { getLocale } from '@/lib/locale';

export const metadata: Metadata = {
  title: { default: BRAND_NAME, template: `%s · ${BRAND_NAME}` },
  applicationName: BRAND_NAME,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#F4F0EB', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, session, selection] = await Promise.all([getLocale(), getSession(), tenantSelection()]);
  return (
    <html lang={locale} data-theme="clinic">
      <body>
        <Providers locale={locale} session={session} selection={selection} timeZone={session?.user.timeZone ?? 'America/Sao_Paulo'}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
