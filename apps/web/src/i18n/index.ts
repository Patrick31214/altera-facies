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
import * as b2Agenda from './areas/b2-agenda';
import * as b2Anamnesis from './areas/b2-anamnesis';
import * as b2Documents from './areas/b2-documents';
import * as b2Beautyplan from './areas/b2-beautyplan';
import * as b2Purchasing from './areas/b2-purchasing';
import * as b2Finance from './areas/b2-finance';
import * as b2Marketing from './areas/b2-marketing';
import * as b2Messaging from './areas/b2-messaging';
import * as b2Care from './areas/b2-care';
import * as b2Portal from './areas/b2-portal';
import * as b2Passport from './areas/b2-passport';
import * as b2Voice from './areas/b2-voice';
import * as b2Emergency from './areas/b2-emergency';
import * as b2Briefing from './areas/b2-briefing';
import * as b2Stock from './areas/b2-stock';
import * as b2Patients from './areas/b2-patients';
import * as b2Lgpd from './areas/b2-lgpd';
import * as face3d from './areas/face3d';
import * as studio from './areas/studio';
import * as camera from './areas/camera';
import * as face3dPages from './areas/face3dPages';
import type { Locale } from './types';
import { messagesTranslator } from './translate';

export * from './types';
export { messagesTranslator } from './translate';

const ptBR = { ...common.ptBR, ...shell.ptBR, ...auth.ptBR, ...account.ptBR, ...team.ptBR, ...founder.ptBR, ...platform.ptBR, ...countries.ptBR, ...billing.ptBR, ...partners.ptBR, ...support.ptBR, ...growth.ptBR, ...overviewNetwork.ptBR, ...b2Agenda.ptBR, ...b2Anamnesis.ptBR, ...b2Documents.ptBR, ...b2Beautyplan.ptBR, ...b2Purchasing.ptBR, ...b2Finance.ptBR, ...b2Marketing.ptBR, ...b2Messaging.ptBR, ...b2Care.ptBR, ...b2Portal.ptBR, ...b2Passport.ptBR, ...b2Voice.ptBR, ...b2Emergency.ptBR, ...b2Briefing.ptBR, ...b2Stock.ptBR, ...b2Patients.ptBR, ...b2Lgpd.ptBR, ...face3d.ptBR, ...studio.ptBR, ...camera.ptBR, ...face3dPages.ptBR };
export type MessageKey = keyof typeof ptBR;
export type Messages = Record<MessageKey, string>;

export const catalogs: Record<Locale, Messages> = {
  'pt-BR': ptBR,
  en: { ...common.en, ...shell.en, ...auth.en, ...account.en, ...team.en, ...founder.en, ...platform.en, ...countries.en, ...billing.en, ...partners.en, ...support.en, ...growth.en, ...overviewNetwork.en, ...b2Agenda.en, ...b2Anamnesis.en, ...b2Documents.en, ...b2Beautyplan.en, ...b2Purchasing.en, ...b2Finance.en, ...b2Marketing.en, ...b2Messaging.en, ...b2Care.en, ...b2Portal.en, ...b2Passport.en, ...b2Voice.en, ...b2Emergency.en, ...b2Briefing.en, ...b2Stock.en, ...b2Patients.en, ...b2Lgpd.en, ...face3d.en, ...studio.en, ...camera.en, ...face3dPages.en },
  es: { ...common.es, ...shell.es, ...auth.es, ...account.es, ...team.es, ...founder.es, ...platform.es, ...countries.es, ...billing.es, ...partners.es, ...support.es, ...growth.es, ...overviewNetwork.es, ...b2Agenda.es, ...b2Anamnesis.es, ...b2Documents.es, ...b2Beautyplan.es, ...b2Purchasing.es, ...b2Finance.es, ...b2Marketing.es, ...b2Messaging.es, ...b2Care.es, ...b2Portal.es, ...b2Passport.es, ...b2Voice.es, ...b2Emergency.es, ...b2Briefing.es, ...b2Stock.es, ...b2Patients.es, ...b2Lgpd.es, ...face3d.es, ...studio.es, ...camera.es, ...face3dPages.es },
};

export type TParams = Record<string, string | number>;
export type TFunction = (key: MessageKey, params?: TParams) => string;

export function translator(locale: Locale): TFunction {
  return messagesTranslator(messagesFor(locale));
}

/**
 * The active locale's catalog with pt-BR filling any gap. The server hands this to the client
 * as data (one locale, never all three in the JavaScript bundle: design.md first-load budget).
 */
export function messagesFor(locale: Locale): Messages {
  return locale === 'pt-BR' ? catalogs['pt-BR'] : { ...catalogs['pt-BR'], ...catalogs[locale] };
}

/** BCP 47 tag for Intl formatting. */
export const intlLocale = (locale: Locale) => locale;
