import '../site.css';
import { BRAND_NAME } from '@af/config/brand';
import type { Metadata, Viewport } from 'next';
import { SITE_LOCALES, htmlLang, siteT } from '@/i18n';
import { SITE_URL } from '@/lib/api';
import { cardo, inter } from '@/lib/fonts';
import { nonce, siteLocaleOf } from '@/lib/page';

export function generateStaticParams() {
  return SITE_LOCALES.map((locale) => ({ locale }));
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0A0B0F' },
    { color: '#0A0B0F' },
  ],
};

export async function generateMetadata({ params }: LayoutProps<'/[locale]'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  const t = siteT(locale);
  return {
    metadataBase: new URL(SITE_URL),
    title: { default: t('meta.title'), template: `%s · ${BRAND_NAME}` },
    description: t('meta.description'),
    applicationName: BRAND_NAME,
    alternates: {
      canonical: `/${locale}`,
      languages: { 'pt-BR': '/pt-br', en: '/en', es: '/es', 'x-default': '/pt-br' },
    },
    openGraph: { type: 'website', siteName: BRAND_NAME, title: t('meta.title'), description: t('meta.description'), url: `/${locale}`, locale: htmlLang(locale).replace('-', '_') },
    twitter: { card: 'summary_large_image', title: t('meta.title'), description: t('meta.description') },
    icons: { icon: '/logo.svg' },
    manifest: '/manifest.webmanifest',
  };
}

/** Root layout of each language (the site has no layout above the language segment). */
export default async function LocaleLayout({ children, params }: LayoutProps<'/[locale]'>) {
  const locale = siteLocaleOf((await params).locale);
  const t = siteT(locale);
  const n = await nonce();
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', '@id': `${SITE_URL}/#org`, name: BRAND_NAME, url: SITE_URL, logo: `${SITE_URL}/logo.svg` },
      { '@type': 'WebSite', '@id': `${SITE_URL}/#site`, url: `${SITE_URL}/${locale}`, name: BRAND_NAME, inLanguage: htmlLang(locale), publisher: { '@id': `${SITE_URL}/#org` } },
      { '@type': 'SoftwareApplication', name: BRAND_NAME, applicationCategory: 'BusinessApplication', operatingSystem: 'Web, iOS, Android', description: t('meta.description') },
    ],
  };
  return (
    <html lang={htmlLang(locale)} data-theme="clinic" className={`${cardo.variable} ${inter.variable}`}>
      <body>
        <a className="skip" href="#conteudo">
          {t('skip')}
        </a>
        {children}
        <script type="application/ld+json" nonce={n} dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      </body>
    </html>
  );
}
