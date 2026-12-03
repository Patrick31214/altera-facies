import 'server-only';
import { headers } from 'next/headers';
import { cache } from 'react';
import { translator, type Locale } from '@/i18n';
import { negotiateLocale } from './negotiate';
import { getPortalSession } from './api/server';

/** The patient's language: their portal setting, else the browser's preference. */
export const getLocale = cache(async (): Promise<Locale> => {
  const session = await getPortalSession();
  if (session) return session.locale;
  return negotiateLocale((await headers()).get('accept-language'));
});

export async function getT() {
  return translator(await getLocale());
}
