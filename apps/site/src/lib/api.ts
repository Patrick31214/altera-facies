import 'server-only';
import type { ApiLocale } from '@/i18n';

/** Server-side calls to the public API (contract: docs/payments.md and the growth endpoints). */
const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

export const SITE_URL = (process.env.PUBLIC_SITE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
export const APP_URL = (process.env.PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

export interface SiteContent {
  country: string;
  locale: string;
  available: boolean;
  content: {
    hero: { title: string; emphasis: string; subtitle: string; ctaLabel: string; filmUrl: string | null; filmDuration: string | null };
    countdown: { launchAt: string | null; waitlistCount: number };
    features: { icon: string; title: string; body: string }[];
    audiences: string[];
    videos: { title: string; posterUrl: string | null; url: string | null }[];
    referral: { title: string; body: string; bonusPositions: number };
    founderOffer: string | null;
    legal: { privacyUrl: string; termsUrl: string };
  };
  plans: { code: string; name: string; priceMonthlyCents: number; currency: string }[];
}

export interface PublicCountry {
  code: string;
  name: string;
  available: boolean;
  defaultLocale: ApiLocale;
  currency: string;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null };

async function get<T>(path: string, revalidate: number): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API}/v1${path}`, { headers: { accept: 'application/json' }, next: { revalidate }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      return { ok: false, status: res.status, code: body?.error?.code ?? null };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch {
    // The API is unreachable (build time, outage): pages fall back to the catalog texts.
    return { ok: false, status: 0, code: null };
  }
}

async function post<T>(path: string, body: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API}/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const json = (await res.json().catch(() => null)) as (T & { error?: { code?: string } }) | null;
    if (!res.ok) return { ok: false, status: res.status, code: json?.error?.code ?? null };
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, status: 0, code: null };
  }
}

export const getSiteContent = (country: string, locale: ApiLocale) => get<SiteContent>(`/public/site?country=${encodeURIComponent(country)}&locale=${encodeURIComponent(locale)}`, 60);

export const getCountries = (locale: ApiLocale) => get<{ items: PublicCountry[] }>(`/public/countries?locale=${encodeURIComponent(locale)}`, 3600);

export const confirmWaitlist = (token: string) => post<{ position: number; referralCode: string; referralUrl: string; total: number }>('/public/waitlist/confirm', { token });

export const unsubscribeWaitlist = (token: string) => post<{ ok: true }>('/public/waitlist/unsubscribe', { token });
