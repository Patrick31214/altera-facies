import type { MetadataRoute } from 'next';
import { SITE_LOCALES } from '@/i18n';
import { SITE_URL } from '@/lib/api';

const PAGES = ['', '/lista', '/privacidade', '/termos'];
const hreflang = { 'pt-br': 'pt-BR', en: 'en', es: 'es' } as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.flatMap((page) =>
    SITE_LOCALES.map((locale) => ({
      url: `${SITE_URL}/${locale}${page}`,
      changeFrequency: page === '' ? ('daily' as const) : ('monthly' as const),
      priority: page === '' ? 1 : 0.5,
      alternates: { languages: Object.fromEntries(SITE_LOCALES.map((l) => [hreflang[l], `${SITE_URL}/${l}${page}`])) },
    })),
  );
}
