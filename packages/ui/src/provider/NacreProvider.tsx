'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ToastProvider } from '../components/Toast';
import { loadUiCatalog, mergeMessages, resolveUiLocale } from '../i18n/format';
import { ptBR } from '../i18n/pt-BR';
import type { DeepPartial, UiLocale, UiMessages } from '../i18n/types';
import type { ThemeName } from '../tokens';
import { UiContext, type LinkComponent, type UiContextValue } from './context';
import { Theme } from './Theme';

export interface NacreProviderProps {
  /** UI language. Any BCP 47 tag is accepted and mapped to pt-BR (default), en or es. */
  locale?: UiLocale | (string & {});
  /**
   * Theme for everything inside. When omitted the provider adds no element and the page follows the
   * `data-theme` on `<html>` (clinic by default).
   */
  theme?: ThemeName;
  /**
   * The catalog of the active locale (e.g. `uiCatalogs[locale]` from `@af/ui/i18n`, passed by a server
   * layout). Without it pt-BR is built in and en/es are loaded on demand, so a client bundle never
   * carries languages the user is not reading.
   */
  catalog?: UiMessages;
  /** Overrides for individual catalog strings. */
  messages?: DeepPartial<UiMessages>;
  /** Link component used for every `href` inside the design system (e.g. Next.js `Link`). */
  linkComponent?: LinkComponent;
  /** IANA time zone for "today" in date pickers (the clinic's zone, e.g. America/Sao_Paulo). */
  timeZone?: string;
  /** Default toast duration in ms. */
  toastDuration?: number;
  children: ReactNode;
}

const intlTags: Record<UiLocale, string> = { 'pt-BR': 'pt-BR', en: 'en-US', es: 'es' };

/**
 * Root provider of the Nacre design system: message catalog, link component, time zone and the toast
 * system (icons default to the Light weight; tooltips carry their own timing). Mount once near the root of every app.
 */
export function NacreProvider({
  locale,
  theme,
  catalog,
  messages,
  linkComponent,
  timeZone,
  toastDuration,
  children,
}: NacreProviderProps) {
  const resolved = resolveUiLocale(locale);
  const [loaded, setLoaded] = useState<{ locale: UiLocale; catalog: UiMessages } | null>(null);
  const needsLoad = !catalog && resolved !== 'pt-BR' && loaded?.locale !== resolved;
  useEffect(() => {
    if (!needsLoad) return;
    let live = true;
    void loadUiCatalog(resolved).then((c) => {
      if (live) setLoaded({ locale: resolved, catalog: c });
    });
    return () => {
      live = false;
    };
  }, [needsLoad, resolved]);
  const base =
    catalog ?? (resolved === 'pt-BR' ? ptBR : loaded?.locale === resolved ? loaded.catalog : ptBR);
  const value = useMemo<UiContextValue>(
    () => ({
      locale: resolved,
      intlLocale:
        locale && resolveUiLocale(locale) === resolved && locale.includes('-') ? locale : intlTags[resolved],
      messages: mergeMessages(base, messages),
      linkComponent: linkComponent ?? 'a',
      timeZone,
    }),
    [resolved, locale, base, messages, linkComponent, timeZone],
  );

  const content = (
    <ToastProvider duration={toastDuration}>{children}</ToastProvider>
  );

  return (
    <UiContext.Provider value={value}>
        {theme ? (
          <Theme theme={theme} mode="contents">
            {content}
          </Theme>
        ) : (
          content
        )}
    </UiContext.Provider>
  );
}
