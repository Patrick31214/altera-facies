'use client';

import { createContext, useContext, type AnchorHTMLAttributes, type ComponentType, type Ref } from 'react';
import { formatMessage } from '../i18n/format';
import type { UiLocale, UiMessages } from '../i18n/types';
import type { ThemeName } from '../tokens';

/** Props every link component receives (a Next.js `Link` satisfies this). */
export type LinkComponentProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  ref?: Ref<HTMLAnchorElement>;
};

export type LinkComponent = ComponentType<LinkComponentProps>;

export interface UiContextValue {
  locale: UiLocale;
  /** BCP 47 tag used with Intl (e.g. "pt-BR", "en-US", "es"). */
  intlLocale: string;
  messages: UiMessages;
  linkComponent: LinkComponent | 'a';
  /** IANA time zone used for "today" in date pickers. Undefined = the browser's. */
  timeZone: string | undefined;
}

export const UiContext = createContext<UiContextValue>({
  locale: 'pt-BR',
  intlLocale: 'pt-BR',
  // Outside a NacreProvider there is no catalog: reading one is a mounting error, said plainly.
  messages: new Proxy({} as UiMessages, {
    get() {
      throw new Error('Nacre components must be rendered inside <NacreProvider catalog={…}>.');
    },
  }),
  linkComponent: 'a',
  timeZone: undefined,
});

/** Null when no explicit theme scope exists (overlays then inherit the theme of `<html>`). */
export const ThemeContext = createContext<ThemeName | null>(null);

export interface UiText {
  /** The resolved message catalog. */
  t: UiMessages;
  locale: UiLocale;
  intlLocale: string;
  /** Fills `{name}` placeholders of a catalog template. */
  format: typeof formatMessage;
}

/** The UI message catalog of the nearest `NacreProvider` (pt-BR when there is none). */
export function useUiText(): UiText {
  const { messages, locale, intlLocale } = useContext(UiContext);
  return { t: messages, locale, intlLocale, format: formatMessage };
}

export function useUiContext(): UiContextValue {
  return useContext(UiContext);
}

/** The theme of the nearest `Theme` / `NacreProvider` scope (used to theme portalled overlays). */
export function useTheme(): ThemeName | undefined {
  return useContext(ThemeContext) ?? undefined;
}
