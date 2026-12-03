'use client';

import { Button, Card, Checkbox, Field, Logo, RadioCardGroup, Skeleton, TextInput, Wordmark } from '@af/ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { secondsUntil, signingError, signingStep } from './status';
import type { SigningDone, SigningReading, SigningView } from './types';
import './documents.css';

/**
 * /assinar/[token] — the patient's signing page (no sign-in: the unguessable link is the access,
 * a one-time code sent to the patient's own contact proves who signs). Mobile first: one step per
 * screen — receive the code, confirm it, read the document, accept and sign, download the copy.
 *
 * The page loads the request in the browser (not on the server), so link previews of messaging
 * apps never count as the patient opening the link (that moment goes into the evidence).
 */
class Failure extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, unknown>,
  ) {
    super(code);
  }
}

async function api<T>(path: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  const res = await fetch(`/v1/documents/signing/${path}`, {
    method: init?.method ?? 'GET',
    headers: { accept: 'application/json', ...(init ? { 'content-type': 'application/json' } : {}) },
    body: init ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    credentials: 'omit',
  });
  const json = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const err = (json as { error?: { code?: string; details?: Record<string, unknown> } } | null)?.error;
    throw new Failure(err?.code ?? (res.status === 404 ? 'not_found' : 'internal_error'), err?.details ?? {});
  }
  return json as T;
}

const CLOSED: Partial<Record<SigningView['status'], MessageKey>> = {
  cancelled: 'signing.closed.cancelled',
  expired: 'signing.closed.expired',
  locked: 'signing.closed.locked',
};

const isFailure = (e: unknown): e is Failure => e instanceof Failure;

export function SigningPage({ token }: { token: string }) {
  const { t, locale } = useApp();
  const [view, setView] = useState<SigningView | null>(null);
  const [reading, setReading] = useState<SigningReading | null>(null);
  const [done, setDone] = useState<SigningDone | null>(null);
  const [fatal, setFatal] = useState<Failure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<'whatsapp' | 'email' | null>(null);
  const [code, setCode] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [changing, setChanging] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const enc = encodeURIComponent(token);
  useEffect(() => {
    api<SigningView>(enc).then(
      (v) => {
        setView(v);
        setChannel(
          v.code?.channel === 'whatsapp' || v.code?.channel === 'email'
            ? v.code.channel
            : (v.channels[0]?.channel ?? null),
        );
      },
      (e: unknown) => setFatal(isFailure(e) ? e : new Failure('internal_error', {})),
    );
  }, [enc]);

  // A clock for the code's resend wait and expiry.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const explain = useCallback(
    (e: unknown) => {
      const f = isFailure(e) ? e : new Failure('internal_error', {});
      const m = signingError(f.code, f.details);
      setError(t(m.key, m.params));
      // The link itself is no longer usable: reload its state so the page shows why.
      if (['link_expired', 'link_revoked', 'invalid_state'].includes(f.code))
        void api<SigningView>(enc).then(setView, () => undefined);
      if (
        f.code === 'otp_invalid' &&
        (f.details.reason === 'access_expired' || f.details.reason === 'access_invalid')
      )
        setReading(null);
    },
    [enc, t],
  );

  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      explain(e);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    step(async () => {
      if (!channel) return;
      const v = await api<SigningView>(`${enc}/code`, { method: 'POST', body: { channel } });
      setView(v);
      setCode('');
      setChanging(false);
    });

  const verify = () =>
    step(async () => {
      try {
        setReading(
          await api<SigningReading>(`${enc}/verify`, { method: 'POST', body: { otp: code.trim() } }),
        );
      } catch (e) {
        // Attempts left and lock state come from the server.
        void api<SigningView>(enc).then(setView, () => undefined);
        throw e;
      }
    });

  const sign = () =>
    step(async () => {
      if (!reading) return;
      setDone(
        await api<SigningDone>(`${enc}/sign`, {
          method: 'POST',
          body: { accessKey: reading.accessKey, accepted: true },
        }),
      );
    });

  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));

  const frame = (body: ReactNode, wide = false) => (
    <main className={`sign-page${wide ? ' sign-page--wide' : ''}`}>
      <Card variant="raised">
        <div className="sign-card">
          <span className="brand-link">
            <Logo size={24} decorative />
            <Wordmark size="sm" />
          </span>
          {body}
          <p className="muted small">{t('signing.secure')}</p>
        </div>
      </Card>
    </main>
  );

  if (fatal) {
    const m = signingError(fatal.code, fatal.details);
    return frame(<p role="alert">{t(m.key, m.params)}</p>);
  }
  if (!view) return frame(<Skeleton height={220} />);

  const current = changing ? 'channel' : signingStep(view, reading, done, now);
  const head = (
    <div>
      <p className="muted small">{view.clinicName}</p>
      <h1 className="af-title sign-title">{view.documentTitle}</h1>
    </div>
  );
  const alert = error && (
    <p className="doc-alert" role="alert">
      {error}
    </p>
  );

  switch (current) {
    case 'done':
      return frame(
        <>
          {head}
          <p className="doc-ok" role="status">
            {t('signing.done.title')}
          </p>
          <p>{t('signing.done.body', { date: dateTime(done!.signedAt) })}</p>
          <Button href={done!.downloadUrl} download={done!.fileName} variant="nacre" fullWidth>
            {t('signing.done.download')}
          </Button>
          <p className="doc-hash">{t('signing.sha', { hash: done!.sha256 })}</p>
        </>,
      );
    case 'closed':
      return frame(
        <>
          {head}
          <p role="status">
            {view.status === 'signed'
              ? t('signing.closed.signed', { date: view.signedAt ? dateTime(view.signedAt) : '—' })
              : t(CLOSED[view.status] ?? 'signing.closed.cancelled')}
          </p>
        </>,
      );
    case 'unavailable':
      return frame(
        <>
          {head}
          <p role="alert">{t('signing.unavailable')}</p>
        </>,
      );
    case 'channel':
      return frame(
        <>
          {head}
          <p>{t('signing.hello', { name: view.patientFirstName })}</p>
          <p>{t('signing.intro', { clinic: view.clinicName })}</p>
          <p className="muted small">{t('signing.expires', { date: dateTime(view.expiresAt) })}</p>
          {view.channels.length === 0 ? (
            <p role="alert">{t('signing.noChannel')}</p>
          ) : (
            <form
              className="doc-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode();
              }}
            >
              <p>{t('signing.codeIntro')}</p>
              <Field label={t('signing.sendTo')}>
                <RadioCardGroup
                  value={channel ?? undefined}
                  onValueChange={setChannel}
                  options={view.channels.map((c) => ({
                    value: c.channel,
                    title: t(`documents.channel.${c.channel}`),
                    description: c.hint,
                  }))}
                />
              </Field>
              {alert}
              <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={!channel}>
                {t('signing.sendCode')}
              </Button>
              {view.code && (
                <Button type="button" variant="quiet" onClick={() => setChanging(false)}>
                  {t('signing.haveCode')}
                </Button>
              )}
            </form>
          )}
        </>,
      );
    case 'code': {
      const c = view.code!;
      const wait = secondsUntil(c.resendAt, now);
      return frame(
        <>
          {head}
          <form
            className="doc-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <p>{t('signing.codeSent', { to: c.hint ?? t(`documents.channel.${c.channel}`) })}</p>
            <Field label={t('signing.codeLabel')} hint={t('signing.attemptsLeft', { n: c.attemptsLeft })}>
              <TextInput
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="[0-9]{6}"
                required
              />
            </Field>
            {alert}
            <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={code.length !== 6}>
              {t('signing.verify')}
            </Button>
            <div className="doc-actions doc-actions--center">
              <Button
                type="button"
                variant="quiet"
                size="sm"
                disabled={wait > 0 || c.codesLeft === 0 || busy}
                onClick={() => void sendCode()}
              >
                {wait > 0 ? t('signing.resendIn', { s: wait }) : t('signing.resend')}
              </Button>
              {view.channels.length > 1 && (
                <Button type="button" variant="quiet" size="sm" onClick={() => setChanging(true)}>
                  {t('signing.otherChannel')}
                </Button>
              )}
            </div>
            <p className="muted small">{t('signing.codesLeft', { n: c.codesLeft })}</p>
          </form>
        </>,
      );
    }
    case 'read': {
      const r = reading!;
      return frame(
        <>
          {head}
          <article
            className="doc-content sign-reading"
            lang={view.locale}
            aria-label={t('signing.read.title')}
          >
            <p className="doc-content__org">{r.content.header.name}</p>
            {r.content.header.lines.map((l) => (
              <p key={l} className="muted small">
                {l}
              </p>
            ))}
            <dl className="doc-facts">
              {r.content.facts.map((f) => (
                <div key={f.label}>
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
            {r.content.blocks.map((b, i) =>
              b.kind === 'heading' ? (
                <h2 key={i}>{b.text}</h2>
              ) : b.kind === 'bullets' ? (
                <ul key={i}>
                  {(b.items ?? []).map((it, j) => (
                    <li key={j}>{it}</li>
                  ))}
                </ul>
              ) : (
                <p key={i}>{b.text}</p>
              ),
            )}
          </article>
          <Button href={r.pdfUrl} target="_blank" rel="noopener" variant="ghost" fullWidth>
            {t('signing.read.pdf', { n: r.pageCount })}
          </Button>
          <form
            className="doc-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void sign();
            }}
          >
            <Checkbox
              label={r.content.closing ?? t('signing.read.accept')}
              checked={accepted}
              onCheckedChange={setAccepted}
              required
            />
            <p className="muted small">{t('signing.legal')}</p>
            {alert}
            <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={!accepted}>
              {t('signing.sign')}
            </Button>
          </form>
          <p className="doc-hash">{t('signing.sha', { hash: r.sha256 })}</p>
        </>,
        true,
      );
    }
  }
}
