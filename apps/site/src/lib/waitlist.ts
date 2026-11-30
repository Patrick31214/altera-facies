import type { SiteMessageKey } from '@/i18n';

/** The waitlist form's values (client side; the API validates again). */
export interface WaitlistValues {
  name: string;
  email: string;
  profession: string;
  clinicName: string;
  phone: string;
  countryCode: string;
  privacy: boolean;
  marketing: boolean;
  /** Honeypot: humans never see or fill it. */
  website: string;
}

export type WaitlistField = 'name' | 'email' | 'phone' | 'privacy' | 'countryCode';
export type WaitlistErrors = Partial<Record<WaitlistField, SiteMessageKey>>;

const EMAIL_RE = /^[^\s@"(),:;<>[\\\]]{1,64}@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function validateWaitlist(v: WaitlistValues): WaitlistErrors {
  const errors: WaitlistErrors = {};
  const name = v.name.trim();
  if (!name) errors.name = 'form.err.required';
  else if (name.length < 2 || name.length > 120) errors.name = 'form.err.name';
  const email = v.email.trim();
  if (!email) errors.email = 'form.err.required';
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = 'form.err.email';
  const digits = v.phone.replace(/\D/g, '');
  if (v.phone.trim() && (digits.length < 8 || digits.length > 15 || /[^\d\s()+.-]/.test(v.phone))) errors.phone = 'form.err.phone';
  if (!/^[A-Z]{2}$/.test(v.countryCode)) errors.countryCode = 'form.err.required';
  if (!v.privacy) errors.privacy = 'form.err.privacy';
  return errors;
}

export interface Utm {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
}

/** UTM tags from a query string (trimmed and bounded). */
export function utmFrom(search: string): Utm | undefined {
  const sp = new URLSearchParams(search);
  const out: Utm = {};
  for (const k of ['source', 'medium', 'campaign', 'content', 'term'] as const) {
    const v = sp.get(`utm_${k}`)?.trim();
    if (v) out[k] = v.slice(0, 100);
  }
  return Object.keys(out).length ? out : undefined;
}

/** The request body of POST /v1/public/waitlist (contract with the API). */
export function waitlistBody(v: WaitlistValues, ctx: { locale: 'pt-BR' | 'en' | 'es'; referralCode: string | null; consentVersion: string; utm?: Utm }) {
  return {
    email: v.email.trim(),
    name: v.name.trim(),
    countryCode: v.countryCode,
    locale: ctx.locale,
    ...(v.profession ? { profession: v.profession } : {}),
    ...(v.clinicName.trim() ? { clinicName: v.clinicName.trim() } : {}),
    ...(v.phone.trim() ? { phone: v.phone.trim() } : {}),
    ...(ctx.referralCode ? { referralCode: ctx.referralCode } : {}),
    consent: { privacy: true as const, marketing: v.marketing, version: ctx.consentVersion },
    ...(ctx.utm ? { utm: ctx.utm } : {}),
    ...(v.website ? { website: v.website } : {}),
  };
}

export const PROFESSIONS = ['dentist', 'doctor', 'biomedical', 'pharmacist', 'nurse', 'course', 'other'] as const;
