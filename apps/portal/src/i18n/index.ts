import * as auth from './areas/auth';
import * as care from './areas/care';
import * as passport from './areas/passport';
import * as privacy from './areas/privacy';
import * as profile from './areas/profile';
import * as records from './areas/records';
import * as shell from './areas/shell';
import { messagesTranslator } from './translate';
import type { Locale } from './types';

export * from './types';
export { messagesTranslator } from './translate';

/**
 * The portal's message catalogs (law 19). A module that adds a portal section (Beauty Plan,
 * Passport, documents, payments, privacy) adds its own area file here, with pt-BR as the source
 * and the same keys in en and es (`Translations<typeof ptBR>`).
 */
const ptBR = { ...shell.ptBR, ...auth.ptBR, ...care.ptBR, ...profile.ptBR, ...passport.ptBR, ...privacy.ptBR, ...records.ptBR };
export type MessageKey = keyof typeof ptBR;
export type Messages = Record<MessageKey, string>;

export const catalogs: Record<Locale, Messages> = {
  'pt-BR': ptBR,
  en: { ...shell.en, ...auth.en, ...care.en, ...profile.en, ...passport.en, ...privacy.en, ...records.en },
  es: { ...shell.es, ...auth.es, ...care.es, ...profile.es, ...passport.es, ...privacy.es, ...records.es },
};

export type TParams = Record<string, string | number>;
export type TFunction = (key: MessageKey, params?: TParams) => string;

export function translator(locale: Locale): TFunction {
  return messagesTranslator(messagesFor(locale));
}

/** The active locale's catalog (pt-BR fills any gap); the server hands only this one to the client. */
export function messagesFor(locale: Locale): Messages {
  return locale === 'pt-BR' ? catalogs['pt-BR'] : { ...catalogs['pt-BR'], ...catalogs[locale] };
}
