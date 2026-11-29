'use client';

import { IconContext } from '@phosphor-icons/react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { useMemo, type ReactNode } from 'react';
import { ToastProvider } from '../components/Toast';
import {
  mergeMessages,
  resolveUiLocale,
  uiCatalogs,
  type DeepPartial,
  type UiLocale,
  type UiMessages,
} from '../i18n';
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

const iconDefaults = { weight: 'light', size: 18, color: 'currentColor', mirrored: false } as const;

/**
 * Root provider of the Nacre design system: message catalog, link component, Phosphor icons in Light weight,
 * tooltip timing and the toast system. Mount once near the root of every app.
 */
export function NacreProvider({
  locale,
  theme,
  messages,
  linkComponent,
  timeZone,
  toastDuration,
  children,
}: NacreProviderProps) {
  const resolved = resolveUiLocale(locale);
  const value = useMemo<UiContextValue>(
    () => ({
      locale: resolved,
      intlLocale:
        locale && resolveUiLocale(locale) === resolved && locale.includes('-') ? locale : intlTags[resolved],
      messages: mergeMessages(uiCatalogs[resolved], messages),
      linkComponent: linkComponent ?? 'a',
      timeZone,
    }),
    [resolved, locale, messages, linkComponent, timeZone],
  );

  const content = (
    <ToastProvider duration={toastDuration}>
      <TooltipPrimitive.Provider delayDuration={350} skipDelayDuration={200}>
        {children}
      </TooltipPrimitive.Provider>
    </ToastProvider>
  );

  return (
    <UiContext.Provider value={value}>
      <IconContext.Provider value={iconDefaults}>
        {theme ? (
          <Theme theme={theme} mode="contents">
            {content}
          </Theme>
        ) : (
          content
        )}
      </IconContext.Provider>
    </UiContext.Provider>
  );
}
