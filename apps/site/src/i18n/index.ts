import { BRAND_NAME } from '@af/config/brand';
import { en } from './en';
import { es } from './es';
import { ptBR, type SiteMessageKey } from './pt-BR';

/** URL segments of the site's languages, and the API's locale for each. */
export const SITE_LOCALES = ['pt-br', 'en', 'es'] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];
export type ApiLocale = 'pt-BR' | 'en' | 'es';
export const DEFAULT_SITE_LOCALE: SiteLocale = 'pt-br';

export function isSiteLocale(v: unknown): v is SiteLocale {
  return typeof v === 'string' && (SITE_LOCALES as readonly string[]).includes(v);
}

export function apiLocale(locale: SiteLocale): ApiLocale {
  return locale === 'pt-br' ? 'pt-BR' : locale;
}

/** BCP 47 tag for <html lang> and Intl. */
export const htmlLang = (locale: SiteLocale) => apiLocale(locale);

const catalogs: Record<ApiLocale, Record<SiteMessageKey, string>> = { 'pt-BR': ptBR, en, es };

export type SiteT = (key: SiteMessageKey, params?: Record<string, string | number>) => string;

/** Translator for one locale; {brand} is always the brand config's name. */
export function siteT(locale: SiteLocale): SiteT {
  const messages = catalogs[apiLocale(locale)];
  return (key, params = {}) => {
    const all: Record<string, string | number> = { brand: BRAND_NAME, ...params };
    return (messages[key] ?? ptBR[key] ?? key).replace(/\{(\w+)\}/g, (m, name: string) => (Object.prototype.hasOwnProperty.call(all, name) ? String(all[name]) : m));
  };
}

/** Version of the privacy text the consent refers to (recorded with every sign-up). */
export const CONSENT_VERSION = '2026-11-30';

export type { SiteMessageKey };
export { ptBR, en, es };
