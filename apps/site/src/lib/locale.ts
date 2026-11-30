import { DEFAULT_SITE_LOCALE, type SiteLocale } from '@/i18n';

/** The site language from an Accept-Language header (q-values respected). */
export function negotiateSiteLocale(acceptLanguage: string | null | undefined): SiteLocale {
  if (!acceptLanguage) return DEFAULT_SITE_LOCALE;
  const ranked = acceptLanguage
    .split(',')
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: tag.toLowerCase(), q: q ? Number(q.slice(2)) : 1, i };
    })
    .filter((r) => r.tag && Number.isFinite(r.q) && r.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of ranked) {
    if (tag.startsWith('pt')) return 'pt-br';
    if (tag.startsWith('es')) return 'es';
    if (tag.startsWith('en')) return 'en';
  }
  return DEFAULT_SITE_LOCALE;
}

const DEFAULT_COUNTRY: Record<SiteLocale, string> = { 'pt-br': 'BR', en: 'US', es: 'MX' };

/**
 * The visitor's country: an explicit choice (?pais=PT) when it is a 2-letter code, else the region
 * of the first Accept-Language tag in the page's language (es-AR → AR), else the language's default.
 */
export function pickCountry(locale: SiteLocale, explicit: string | null | undefined, acceptLanguage: string | null | undefined): string {
  const e = (explicit ?? '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(e)) return e;
  const lang = locale === 'pt-br' ? 'pt' : locale;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const tag = part.split(';')[0]?.trim() ?? '';
    const m = /^([a-z]{2,3})-([A-Za-z]{2})$/i.exec(tag);
    if (m && m[1]!.toLowerCase() === lang) return m[2]!.toUpperCase();
  }
  return DEFAULT_COUNTRY[locale];
}

/** Referral codes travel in URLs: letters, digits, "_" and "-" only. */
export function cleanReferralCode(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return /^[A-Za-z0-9_-]{4,40}$/.test(s) ? s : null;
}
