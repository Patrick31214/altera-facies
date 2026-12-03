import '@af/ui/styles.css';
import '@af/pwa/styles.css';
import './app.css';
import { BRAND_NAME } from '@af/config/brand';
import { pwaMessages } from '@af/pwa/messages';
import { resolveUiLocale, uiCatalogs } from '@af/ui/i18n';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { messagesFor } from '@/i18n';
import { activePatient, getPortalSession } from '@/lib/api/server';
import { getLocale } from '@/lib/locale';

export const metadata: Metadata = {
  title: { default: `${BRAND_NAME} · Paciente`, template: `%s · ${BRAND_NAME}` },
  applicationName: BRAND_NAME,
  // Health data: never indexed.
  robots: { index: false, follow: false },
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
  const [locale, session, patient] = await Promise.all([getLocale(), getPortalSession(), activePatient()]);
  return (
    <html lang={locale} data-theme="clinic">
      <body>
        <Providers locale={locale} messages={messagesFor(locale)} uiCatalog={uiCatalogs[resolveUiLocale(locale)]} pwaMessages={pwaMessages[locale]} session={session} patient={patient}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
