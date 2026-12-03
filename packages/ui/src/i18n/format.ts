import type { DeepPartial, UiLocale, UiMessages } from './types';

export const defaultLocale: UiLocale = 'pt-BR';

/** Maps any BCP 47 tag to a supported catalog: "pt", "pt-PT" → pt-BR, "en-US" → en, "es-MX" → es. */
export function resolveUiLocale(tag: string | undefined): UiLocale {
  const lower = (tag ?? '').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('es')) return 'es';
  return 'pt-BR';
}

/** Fills `{name}` placeholders. Unknown placeholders are left as they are. */
export function formatMessage(
  template: string,
  values: Readonly<Record<string, string | number>> = {},
): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

/** Merges partial overrides into a catalog (used by `NacreProvider messages`). */
export function mergeMessages(base: UiMessages, overrides?: DeepPartial<UiMessages>): UiMessages {
  if (!overrides) return base;
  const out = { ...base } as Record<string, Record<string, string>>;
  for (const [section, values] of Object.entries(overrides) as Array<
    [string, Record<string, string> | undefined]
  >) {
    if (values) out[section] = { ...out[section], ...values };
  }
  return out as unknown as UiMessages;
}

/** Loads one catalog on demand (NacreProvider without a `catalog` prop). */
export function loadUiCatalog(locale: UiLocale): Promise<UiMessages> {
  if (locale === 'en') return import('./en').then((m) => m.en);
  if (locale === 'es') return import('./es').then((m) => m.es);
  return import('./pt-BR').then((m) => m.ptBR);
}
