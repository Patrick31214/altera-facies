'use client';

import { useId, useRef, useState } from 'react';
import type { FormKey, FormLabels } from '@/lib/form-labels';
import { track } from '@/lib/track';
import { PROFESSIONS, utmFrom, validateWaitlist, waitlistBody, type WaitlistErrors, type WaitlistValues } from '@/lib/waitlist';

interface Props {
  labels: FormLabels;
  locale: 'pt-BR' | 'en' | 'es';
  siteLocale: string;
  country: string;
  countries: readonly { code: string; name: string }[];
  referralCode: string | null;
  consentVersion: string;
  headingLevel?: 'h1' | 'h2';
}

const EMPTY = (country: string): WaitlistValues => ({ name: '', email: '', profession: '', clinicName: '', phone: '', countryCode: country, privacy: false, marketing: false, website: '' });

export function WaitlistForm({ labels: l, locale, siteLocale, country, countries, referralCode, consentVersion, headingLevel = 'h2' }: Props) {
  const id = useId();
  const [v, setV] = useState<WaitlistValues>(() => EMPTY(country));
  const [errors, setErrors] = useState<WaitlistErrors>({});
  const [status, setStatus] = useState<'idle' | 'sending' | 'done'>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);
  const summary = useRef<HTMLParagraphElement>(null);
  const Heading = headingLevel;

  const set = <K extends keyof WaitlistValues>(k: K, value: WaitlistValues[K]) => {
    if (!started.current) {
      started.current = true;
      track('form_start');
    }
    setV((s) => ({ ...s, [k]: value }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateWaitlist(v);
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => summary.current?.focus());
      return;
    }
    setStatus('sending');
    try {
      const res = await fetch('/v1/public/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(waitlistBody(v, { locale, referralCode, consentVersion, utm: utmFrom(location.search) })),
      });
      if (res.status === 202 || res.ok) {
        track('form_submit');
        setStatus('done');
        return;
      }
      setFailure(res.status === 429 ? l['form.err.rate'] : l['form.err.generic']);
    } catch {
      setFailure(l['form.err.generic']);
    }
    setStatus('idle');
  };

  if (status === 'done') {
    return (
      <div className="done" role="status" aria-live="polite">
        <Heading className="title sec__title">{l['form.done.title']}</Heading>
        <p>
          {l.doneBefore}
          <strong>{v.email.trim()}</strong>
          {l.doneAfter}
        </p>
        <div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setV(EMPTY(v.countryCode));
              setStatus('idle');
            }}
          >
            {l['form.done.again']}
          </button>
        </div>
      </div>
    );
  }

  const err = (k: keyof WaitlistErrors) => (errors[k] ? l[errors[k] as FormKey] : null);
  const describe = (k: keyof WaitlistErrors) => (errors[k] ? `${id}-${k}-err` : undefined);
  const hasErrors = Object.keys(errors).length > 0;

  return (
    <form className="form" noValidate onSubmit={(e) => void submit(e)} aria-labelledby={`${id}-title`}>
      <div>
        <Heading id={`${id}-title`} className="title sec__title" style={{ marginBottom: 6 }}>
          {l['form.title']}
        </Heading>
        <p className="muted small" style={{ margin: 0 }}>
          {l['form.subtitle']}
        </p>
      </div>
      {referralCode ? <p className="small">{l['form.referred']}</p> : null}
      <p ref={summary} tabIndex={-1} className="err" role="alert" aria-live="assertive">
        {hasErrors ? l['form.errors'] : failure}
      </p>
      <div className="form__row">
        <div className="field">
          <label htmlFor={`${id}-name`}>{l['form.name']}</label>
          <input id={`${id}-name`} name="name" autoComplete="name" required maxLength={120} value={v.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} aria-describedby={describe('name')} />
          {err('name') ? <p id={`${id}-name-err`} className="err">{err('name')}</p> : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-email`}>{l['form.email']}</label>
          <input id={`${id}-email`} name="email" type="email" inputMode="email" autoComplete="email" required maxLength={254} value={v.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!errors.email} aria-describedby={describe('email')} />
          {err('email') ? <p id={`${id}-email-err`} className="err">{err('email')}</p> : null}
        </div>
      </div>
      <div className="form__row">
        <div className="field">
          <label htmlFor={`${id}-prof`}>{l['form.profession']}</label>
          <select id={`${id}-prof`} name="profession" value={v.profession} onChange={(e) => set('profession', e.target.value)}>
            <option value="">{l['form.professionPlaceholder']}</option>
            {PROFESSIONS.map((p) => (
              <option key={p} value={p}>
                {l[`prof.${p}`]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-country`}>{l['form.country']}</label>
          <select id={`${id}-country`} name="countryCode" value={v.countryCode} onChange={(e) => set('countryCode', e.target.value)} aria-invalid={!!errors.countryCode} aria-describedby={describe('countryCode')}>
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          {err('countryCode') ? <p id={`${id}-countryCode-err`} className="err">{err('countryCode')}</p> : null}
        </div>
      </div>
      <div className="form__row">
        <div className="field">
          <label htmlFor={`${id}-clinic`}>{l['form.clinic']}</label>
          <input id={`${id}-clinic`} name="clinicName" autoComplete="organization" maxLength={200} value={v.clinicName} onChange={(e) => set('clinicName', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-phone`}>{l['form.phone']}</label>
          <input id={`${id}-phone`} name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={30} value={v.phone} onChange={(e) => set('phone', e.target.value)} aria-invalid={!!errors.phone} aria-describedby={describe('phone')} />
          {err('phone') ? <p id={`${id}-phone-err`} className="err">{err('phone')}</p> : null}
        </div>
      </div>
      <div className="hp" aria-hidden="true">
        <label htmlFor={`${id}-website`}>{l['form.website']}</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" value={v.website} onChange={(e) => setV((s) => ({ ...s, website: e.target.value }))} />
      </div>
      <div className="check">
        <input id={`${id}-privacy`} type="checkbox" name="privacy" checked={v.privacy} onChange={(e) => set('privacy', e.target.checked)} aria-invalid={!!errors.privacy} aria-describedby={describe('privacy')} />
        <label htmlFor={`${id}-privacy`}>
          {l.privacyBefore}
          <a href={`/${siteLocale}/privacidade`} target="_blank" rel="noopener">
            {l['form.privacyLink']}
          </a>
          {l.privacyAfter}
        </label>
      </div>
      {err('privacy') ? <p id={`${id}-privacy-err`} className="err">{err('privacy')}</p> : null}
      <div className="check">
        <input id={`${id}-marketing`} type="checkbox" name="marketing" checked={v.marketing} onChange={(e) => set('marketing', e.target.checked)} />
        <label htmlFor={`${id}-marketing`}>{l['form.marketing']}</label>
      </div>
      <div>
        <button type="submit" className="btn btn--ink" disabled={status === 'sending'}>
          {status === 'sending' ? l['form.sending'] : l['form.submit']}
        </button>
      </div>
    </form>
  );
}
