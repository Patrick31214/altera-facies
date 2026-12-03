import { BRAND_NAME } from '@af/config/brand';
import { describe, expect, it } from 'vitest';
import { apiLocale, en, es, isSiteLocale, ptBR, siteT } from '@/i18n';
import { MAX_BATCH, createBatcher, newSessionId, referrerOrigin, trackingRefused, type AnalyticsEvent } from './analytics';
import { countdown } from './countdown';
import { cleanReferralCode, negotiateSiteLocale, pickCountry } from './locale';
import { utmFrom, validateWaitlist, waitlistBody, type WaitlistValues } from './waitlist';

describe('catalogs', () => {
  it('en and es define every pt-BR key, none empty, and the brand comes from the brand config', () => {
    const keys = Object.keys(ptBR).sort();
    expect(Object.keys(en).sort()).toEqual(keys);
    expect(Object.keys(es).sort()).toEqual(keys);
    for (const k of keys) {
      expect((en as Record<string, string>)[k]?.length, k).toBeGreaterThan(0);
      expect((es as Record<string, string>)[k]?.length, k).toBeGreaterThan(0);
    }
    for (const catalog of [ptBR, en, es]) for (const v of Object.values(catalog)) expect(v).not.toContain(BRAND_NAME);
    expect(siteT('pt-br')('footer.copy', { year: 2026 })).toBe(`© 2026 ${BRAND_NAME} · nome provisório`);
    expect(siteT('en')('referral.body', { n: 3 })).toContain('+3 places');
    expect(siteT('es')('hero.title')).toContain('{emphasis}');
    expect(apiLocale('pt-br')).toBe('pt-BR');
    expect(isSiteLocale('es')).toBe(true);
    expect(isSiteLocale('pt-BR')).toBe(false);
  });
});

describe('language and country', () => {
  it('negotiates the site language with q-values', () => {
    expect(negotiateSiteLocale(null)).toBe('pt-br');
    expect(negotiateSiteLocale('en-US,en;q=0.9')).toBe('en');
    expect(negotiateSiteLocale('fr-FR, es;q=0.8, pt;q=0.5')).toBe('es');
    expect(negotiateSiteLocale('en;q=0.4, pt-PT;q=0.9')).toBe('pt-br');
    expect(negotiateSiteLocale('de, fr')).toBe('pt-br');
    expect(negotiateSiteLocale('en;q=0, es')).toBe('es');
  });
  it('picks the country: explicit choice, then the region of the language, then the default', () => {
    expect(pickCountry('pt-br', 'pt', null)).toBe('PT');
    expect(pickCountry('es', null, 'es-AR,es;q=0.9')).toBe('AR');
    expect(pickCountry('en', 'nope', 'pt-BR,en-GB;q=0.8')).toBe('GB');
    expect(pickCountry('pt-br', undefined, 'en-US')).toBe('BR');
    expect(pickCountry('es', '', null)).toBe('MX');
    expect(pickCountry('en', null, undefined)).toBe('US');
  });
  it('accepts only clean referral codes', () => {
    expect(cleanReferralCode('Ab12_-x')).toBe('Ab12_-x');
    expect(cleanReferralCode(' code ')).toBe('code');
    expect(cleanReferralCode('<script>')).toBeNull();
    expect(cleanReferralCode('abc')).toBeNull();
    expect(cleanReferralCode(undefined)).toBeNull();
  });
});

const valid: WaitlistValues = { name: 'Dra. Marina', email: 'marina@example.com', profession: 'dentist', clinicName: '', phone: '', countryCode: 'BR', privacy: true, marketing: false, website: '' };

describe('waitlist form', () => {
  it('validates names, e-mails, phones, the country and the privacy consent', () => {
    expect(validateWaitlist(valid)).toEqual({});
    expect(validateWaitlist({ ...valid, name: ' ', email: '', privacy: false, countryCode: '' })).toEqual({ name: 'form.err.required', email: 'form.err.required', privacy: 'form.err.privacy', countryCode: 'form.err.required' });
    expect(validateWaitlist({ ...valid, name: 'A', email: 'a@b' })).toEqual({ name: 'form.err.name', email: 'form.err.email' });
    expect(validateWaitlist({ ...valid, name: 'x'.repeat(121) }).name).toBe('form.err.name');
    expect(validateWaitlist({ ...valid, phone: '123' }).phone).toBe('form.err.phone');
    expect(validateWaitlist({ ...valid, phone: '+55 (11) 91234-5678' })).toEqual({});
    expect(validateWaitlist({ ...valid, phone: '11 9123x4567' }).phone).toBe('form.err.phone');
  });
  it('builds the API body: consent with its version, marketing opt-in as given, optional fields only when filled', () => {
    expect(waitlistBody(valid, { locale: 'pt-BR', referralCode: null, consentVersion: '2026-11-30' })).toEqual({
      email: 'marina@example.com',
      name: 'Dra. Marina',
      countryCode: 'BR',
      locale: 'pt-BR',
      profession: 'dentist',
      consent: { privacy: true, marketing: false, version: '2026-11-30' },
    });
    const full = waitlistBody({ ...valid, profession: '', clinicName: ' Aurora ', phone: '11 91234-5678', marketing: true, website: 'bot' }, { locale: 'en', referralCode: 'REF123', consentVersion: 'v', utm: { source: 'ig' } });
    expect(full).toMatchObject({ clinicName: 'Aurora', phone: '11 91234-5678', referralCode: 'REF123', consent: { marketing: true }, utm: { source: 'ig' }, website: 'bot' });
    expect(full).not.toHaveProperty('profession');
  });
  it('reads UTM tags from the query string', () => {
    expect(utmFrom('?utm_source=instagram&utm_campaign=lancamento&x=1')).toEqual({ source: 'instagram', campaign: 'lancamento' });
    expect(utmFrom('?a=b')).toBeUndefined();
    expect(utmFrom(`?utm_term=${'x'.repeat(200)}`)?.term).toHaveLength(100);
  });
});

describe('first-party analytics', () => {
  const ev = (i: number): AnalyticsEvent => ({ type: 'pageview', path: `/p${i}`, country: 'BR', locale: 'pt-BR', sessionId: 's' });
  it('batches events, flushes after a quiet period, and never sends more than the batch limit', () => {
    const sent: AnalyticsEvent[][] = [];
    const timers: (() => void)[] = [];
    let canceled = 0;
    const b = createBatcher((e) => sent.push(e), { delayMs: 10, schedule: (fn) => timers.push(fn), cancel: () => canceled++ });
    b.push(ev(1));
    b.push(ev(2));
    expect(b.pending()).toBe(2);
    expect(sent).toHaveLength(0);
    timers.at(-1)!();
    expect(sent).toEqual([[ev(1), ev(2)]]);
    for (let i = 0; i < MAX_BATCH + 5; i++) b.push(ev(i));
    expect(sent[1]).toHaveLength(MAX_BATCH);
    b.flush();
    expect(sent[2]).toHaveLength(5);
    expect(b.pending()).toBe(0);
    expect(canceled).toBeGreaterThan(0);
  });
  it('uses real timers by default', async () => {
    const sent: AnalyticsEvent[][] = [];
    const b = createBatcher((e) => sent.push(e), { delayMs: 5 });
    b.push(ev(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(1);
  });
  it('respects Do Not Track and Global Privacy Control', () => {
    expect(trackingRefused({ doNotTrack: '1' })).toBe(true);
    expect(trackingRefused({ globalPrivacyControl: true })).toBe(true);
    expect(trackingRefused({ doNotTrack: null }, { doNotTrack: '1' })).toBe(true);
    expect(trackingRefused({ doNotTrack: '0', globalPrivacyControl: false })).toBe(false);
    expect(trackingRefused(undefined)).toBe(true);
  });
  it('keeps only the referrer’s origin and makes random, non-identifying session ids', () => {
    expect(referrerOrigin('https://www.google.com/search?q=clinica', 'https://site.example')).toBe('https://www.google.com');
    expect(referrerOrigin('https://site.example/pt-br', 'https://site.example')).toBeUndefined();
    expect(referrerOrigin('', 'https://site.example')).toBeUndefined();
    expect(newSessionId(() => 0.5)).toMatch(/^[a-z0-9]{16}$/);
    expect(newSessionId()).not.toBe(newSessionId());
  });
});

describe('countdown', () => {
  it('counts whole days and remaining hours, never negative', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    expect(countdown('2026-12-04T15:30:00Z', now)).toEqual({ days: 4, hours: 3 });
    expect(countdown('2026-11-01T00:00:00Z', now)).toEqual({ days: 0, hours: 0 });
    expect(countdown(null, now)).toBeNull();
    expect(countdown('not a date', now)).toBeNull();
  });
});
