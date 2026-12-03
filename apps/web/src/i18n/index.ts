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
import * as billing from './areas/billing';
import * as partners from './areas/partners';
import * as support from './areas/support';
import * as growth from './areas/growth';
import * as overviewNetwork from './areas/overview-network';
import type { Locale } from './types';

export * from './types';

const ptBR = { ...common.ptBR, ...shell.ptBR, ...auth.ptBR, ...account.ptBR, ...team.ptBR, ...founder.ptBR, ...platform.ptBR, ...countries.ptBR, ...billing.ptBR, ...partners.ptBR, ...support.ptBR, ...growth.ptBR, ...overviewNetwork.ptBR };
export type MessageKey = keyof typeof ptBR;
export type Messages = Record<MessageKey, string>;

export const catalogs: Record<Locale, Messages> = {
  'pt-BR': ptBR,
  en: { ...common.en, ...shell.en, ...auth.en, ...account.en, ...team.en, ...founder.en, ...platform.en, ...countries.en, ...billing.en, ...partners.en, ...support.en, ...growth.en, ...overviewNetwork.en },
  es: { ...common.es, ...shell.es, ...auth.es, ...account.es, ...team.es, ...founder.es, ...platform.es, ...countries.es, ...billing.es, ...partners.es, ...support.es, ...growth.es, ...overviewNetwork.es },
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
