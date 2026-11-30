import 'server-only';
import { headers } from 'next/headers';
import { cache } from 'react';
import { DEFAULT_LOCALE, isLocale, translator, type Locale } from '@/i18n';
import { getSession } from './api/server';

function negotiate(acceptLanguage: string | null): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  for (const part of acceptLanguage.split(',')) {
    const tag = part.split(';')[0]?.trim().toLowerCase() ?? '';
    if (tag.startsWith('pt')) return 'pt-BR';
    if (tag.startsWith('en')) return 'en';
    if (tag.startsWith('es')) return 'es';
  }
  return DEFAULT_LOCALE;
}

/** The person's language: their profile setting, else the browser's preference. */
export const getLocale = cache(async (): Promise<Locale> => {
  const session = await getSession();
  if (session && isLocale(session.user.locale)) return session.user.locale;
  return negotiate((await headers()).get('accept-language'));
});

export async function getT() {
  return translator(await getLocale());
}
