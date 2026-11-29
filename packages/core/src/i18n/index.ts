import { BRAND_NAME } from '@af/config/brand';
import { en } from './en';
import { es } from './es';
import { ptBR, type MessageKey } from './pt-BR';

export type { MessageKey } from './pt-BR';
export const LOCALES = ['pt-BR', 'en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'pt-BR';

/** A text in the three supported languages, used by definitions that carry their own labels. */
export interface LocalizedText {
  readonly 'pt-BR': string;
  readonly en: string;
  readonly es: string;
}

export const L = (ptBRText: string, enText: string, esText: string): LocalizedText => ({
  'pt-BR': ptBRText,
  en: enText,
  es: esText,
});

const catalogs: Record<Locale, Map<string, string>> = {
  'pt-BR': new Map(Object.entries(ptBR)),
  en: new Map(Object.entries(en)),
  es: new Map(Object.entries(es)),
};

/**
 * Registers a family of messages (permission, action and entitlement labels are defined
 * next to their definitions). Re-registering the same key with a different text throws.
 */
export function registerMessages(entries: Record<string, LocalizedText>): void {
  for (const [key, text] of Object.entries(entries)) {
    for (const locale of LOCALES) {
      const existing = catalogs[locale].get(key);
      if (existing !== undefined && existing !== text[locale]) {
        throw new Error(`message ${key} (${locale}) registered twice with different texts`);
      }
      catalogs[locale].set(key, text[locale]);
    }
  }
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** Picks the best supported locale from an Accept-Language header. */
export function negotiateLocale(acceptLanguage: string | undefined | null): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  const ranked = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.find((p) => p.trim().startsWith('q='));
      return { tag: tag.toLowerCase(), q: q ? Number(q.trim().slice(2)) || 0 : 1 };
    })
    .sort((a, b) => b.q - a.q);
  for (const { tag } of ranked) {
    if (tag.startsWith('pt')) return 'pt-BR';
    if (tag.startsWith('en')) return 'en';
    if (tag.startsWith('es')) return 'es';
  }
  return DEFAULT_LOCALE;
}

export type MessageParams = Record<string, string | number>;

/** Translates a key; falls back to pt-BR, then to the key itself (never throws at runtime). */
export function t(locale: Locale, key: MessageKey, params: MessageParams = {}): string {
  const template = catalogs[locale].get(key) ?? catalogs[DEFAULT_LOCALE].get(key) ?? key;
  const all: MessageParams = { brand: BRAND_NAME, ...params };
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(all, name) ? String(all[name]) : match,
  );
}

export function hasMessage(key: string, locale: Locale = DEFAULT_LOCALE): boolean {
  return catalogs[locale].has(key);
}

export function catalogKeys(locale: Locale): string[] {
  return [...catalogs[locale].keys()];
}

export function localizedText(text: LocalizedText, locale: Locale): string {
  return text[locale];
}
