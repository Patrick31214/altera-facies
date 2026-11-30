import * as account from './areas/account';
import * as auth from './areas/auth';
import * as common from './areas/common';
import * as founder from './areas/founder';
import * as shell from './areas/shell';
import * as team from './areas/team';
// Build 2
import * as platform from './areas/platform';
// Build 4 — countries, payments, growth and network
import * as countries from './areas/countries';
import * as face3d from './areas/face3d';
import * as studio from './areas/studio';
import * as camera from './areas/camera';
import * as face3dPages from './areas/face3dPages';
import type { Locale } from './types';

export * from './types';

const ptBR = { ...common.ptBR, ...shell.ptBR, ...auth.ptBR, ...account.ptBR, ...team.ptBR, ...founder.ptBR, ...platform.ptBR, ...countries.ptBR, ...face3d.ptBR, ...studio.ptBR, ...camera.ptBR, ...face3dPages.ptBR };
export type MessageKey = keyof typeof ptBR;
export type Messages = Record<MessageKey, string>;

export const catalogs: Record<Locale, Messages> = {
  'pt-BR': ptBR,
  en: { ...common.en, ...shell.en, ...auth.en, ...account.en, ...team.en, ...founder.en, ...platform.en, ...countries.en, ...face3d.en, ...studio.en, ...camera.en, ...face3dPages.en },
  es: { ...common.es, ...shell.es, ...auth.es, ...account.es, ...team.es, ...founder.es, ...platform.es, ...countries.es, ...face3d.es, ...studio.es, ...camera.es, ...face3dPages.es },
};

export type TParams = Record<string, string | number>;
export type TFunction = (key: MessageKey, params?: TParams) => string;

export function translator(locale: Locale): TFunction {
  const messages = catalogs[locale];
  return (key, params = {}) =>
    (messages[key] ?? catalogs['pt-BR'][key] ?? key).replace(/\{(\w+)\}/g, (m, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m,
    );
}

/** BCP 47 tag for Intl formatting. */
export const intlLocale = (locale: Locale) => locale;
