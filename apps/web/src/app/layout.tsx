import '@af/ui/styles.css';
import '@af/pwa/styles.css';
import '@/features/platform/platform.css';
import './app.css';
import { BRAND_NAME } from '@af/config/brand';
import { pwaMessages } from '@af/pwa/messages';
import { resolveUiLocale, uiCatalogs } from '@af/ui/i18n';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { getSession, tenantSelection } from '@/lib/api/server';
import { messagesFor } from '@/i18n';
import { getLocale } from '@/lib/locale';

export const metadata: Metadata = {
  title: { default: BRAND_NAME, template: `%s · ${BRAND_NAME}` },
  applicationName: BRAND_NAME,
  robots: { index: false, follow: false },
  // Build 2: installable PWA (manifest from app/manifest.ts; icons generated from the logo).
  appleWebApp: { capable: true, title: BRAND_NAME, statusBarStyle: 'default' },
  icons: { apple: '/pwa/apple-touch-icon.png' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F4F0EB' },
    { media: '(prefers-color-scheme: dark)', color: '#0A0B0F' },
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, session, selection] = await Promise.all([getLocale(), getSession(), tenantSelection()]);
  return (
    <html lang={locale} data-theme="clinic">
      <body>
        <Providers locale={locale} messages={messagesFor(locale)} uiCatalog={uiCatalogs[resolveUiLocale(locale)]} pwaMessages={pwaMessages[locale]} session={session} selection={selection} timeZone={session?.user.timeZone ?? 'America/Sao_Paulo'}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
