import { BRAND_NAME } from '@af/config/brand';
import { ImageResponse } from 'next/og';
import { isSiteLocale, siteT } from '@/i18n';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = BRAND_NAME;

/** Open Graph card per language (generated; no third-party assets). */
export default async function OpenGraphImage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = siteT(isSiteLocale(locale) ? locale : 'pt-br');
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: 80, background: 'linear-gradient(135deg, #0A0B0F 0%, #1E2130 100%)', color: '#ECE9F3' }}>
        <div style={{ fontSize: 34, opacity: 0.8, marginBottom: 24 }}>{BRAND_NAME}</div>
        <div style={{ fontSize: 76, lineHeight: 1.05, maxWidth: 900 }}>{t('hero.title', { emphasis: t('hero.emphasis') })}</div>
        <div style={{ marginTop: 40, height: 10, width: 360, borderRadius: 10, background: 'linear-gradient(118deg, #F2B9CA, #C9B8F5, #A7E0D3)' }} />
      </div>
    ),
    size,
  );
}
