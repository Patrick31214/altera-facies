import 'server-only';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { CONSENT_VERSION, apiLocale, isSiteLocale, siteT, type SiteLocale } from '@/i18n';
import { FORM_KEYS, type FormKey, type FormLabels } from './form-labels';
import { getCountries, getSiteContent, type PublicCountry, type SiteContent } from './api';
import { pickCountry } from './locale';

/** What the landing renders: the published content, or the catalog copy (never invented numbers). */
export interface LandingModel {
  locale: SiteLocale;
  country: string;
  available: boolean | null;
  hero: SiteContent['content']['hero'];
  launchAt: string | null;
  waitlistCount: number | null;
  features: SiteContent['content']['features'];
  audiences: string[];
  videos: SiteContent['content']['videos'];
  referral: SiteContent['content']['referral'];
  founderOffer: string | null;
  plans: SiteContent['plans'];
  countries: PublicCountry[];
  live: boolean;
}

export function siteLocaleOf(param: string): SiteLocale {
  if (!isSiteLocale(param)) notFound();
  return param;
}

export async function nonce(): Promise<string | undefined> {
  return (await headers()).get('x-nonce') ?? undefined;
}

export async function resolveCountry(locale: SiteLocale, explicit: string | string[] | undefined): Promise<string> {
  const e = Array.isArray(explicit) ? explicit[0] : explicit;
  return pickCountry(locale, e, (await headers()).get('accept-language'));
}

export function catalogContent(locale: SiteLocale): Omit<LandingModel, 'locale' | 'country' | 'countries' | 'available' | 'live' | 'plans' | 'launchAt' | 'waitlistCount'> {
  const t = siteT(locale);
  return {
    hero: { title: t('hero.title', { emphasis: t('hero.emphasis') }), emphasis: t('hero.emphasis'), subtitle: t('hero.subtitle'), ctaLabel: t('hero.cta'), filmUrl: null, filmDuration: null },
    features: (['f1', 'f2', 'f3', 'f4', 'f5', 'f6'] as const).map((f, i) => ({ icon: ['cube', 'scan', 'passport', 'heart', 'chat', 'wallet'][i] as string, title: t(`${f}.title`), body: t(`${f}.body`) })),
    audiences: (['aud.1', 'aud.2', 'aud.3', 'aud.4', 'aud.5', 'aud.6'] as const).map((k) => t(k)),
    videos: (['v1', 'v2', 'v3'] as const).map((v) => ({ title: t(`${v}.title`), posterUrl: null, url: null })),
    referral: { title: t('referral.title'), body: t('referral.body', { n: 3 }), bonusPositions: 3 },
    founderOffer: t('founder.offer'),
  };
}

export async function landingModel(locale: SiteLocale, country: string): Promise<LandingModel> {
  const [content, countries] = await Promise.all([getSiteContent(country, apiLocale(locale)), getCountries(apiLocale(locale))]);
  const fallback = catalogContent(locale);
  const list = countries.ok ? countries.data.items : [];
  if (!content.ok) {
    return { locale, country, available: list.find((c) => c.code === country)?.available ?? null, ...fallback, launchAt: null, waitlistCount: null, plans: [], countries: list, live: false };
  }
  const c = content.data.content;
  return {
    locale,
    country: content.data.country,
    available: content.data.available,
    hero: c.hero,
    launchAt: c.countdown.launchAt,
    waitlistCount: c.countdown.waitlistCount,
    features: c.features.length ? c.features : fallback.features,
    audiences: c.audiences.length ? c.audiences : fallback.audiences,
    videos: c.videos.length ? c.videos : fallback.videos,
    referral: c.referral,
    founderOffer: c.founderOffer,
    plans: content.data.plans,
    countries: list,
    live: true,
  };
}

/** Splits "text {name} text" around one placeholder (to put a link or emphasis in the middle). */
export function around(text: string, marker: string): [string, string] {
  const i = text.indexOf(marker);
  return i < 0 ? [text, ''] : [text.slice(0, i), text.slice(i + marker.length)];
}

export function formLabels(locale: SiteLocale): FormLabels {
  const t = siteT(locale);
  const labels = Object.fromEntries(FORM_KEYS.map((k) => [k, t(k)])) as Record<FormKey, string>;
  const [privacyBefore, privacyAfter] = around(t('form.privacy', { version: CONSENT_VERSION }), '{link}');
  const [doneBefore, doneAfter] = around(t('form.done.body'), '{email}');
  return { ...labels, privacyBefore, privacyAfter, doneBefore, doneAfter };
}

export function countryOptions(model: Pick<LandingModel, 'countries' | 'country'>): { code: string; name: string }[] {
  if (model.countries.length) return model.countries.map((c) => ({ code: c.code, name: c.name }));
  return [{ code: model.country, name: model.country }];
}
