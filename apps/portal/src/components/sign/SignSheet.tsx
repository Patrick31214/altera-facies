'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Field, RadioCardGroup, Sheet, Skeleton, TextInput } from '@af/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePortal } from '@/lib/portal';
import { signError, signStep, type SigningReading, type SigningView } from '@/lib/records';

/**
 * Signing in the portal (a document or a Beauty Plan), over the page with its own URL
 * (`?assinar=<id>`). The portal session proves who the patient is; the one-time code sent to the
 * patient's own contact is still asked, because it is the signature's evidence (the same flow as
 * the signing link, recorded the same way). `start` opens the signing request when the sheet opens.
 */
export function SignSheet({ title, start, onClose, onSigned }: { title: string; start: () => Promise<{ token: string }>; onClose: () => void; onSigned: () => void }) {
  const { t, call } = usePortal();
  const [token, setToken] = useState<string | null>(null);
  const [view, setView] = useState<SigningView | null>(null);
  const [reading, setReading] = useState<SigningReading | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<'whatsapp' | 'email' | null>(null);
  const [code, setCode] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const started = useRef(false);

  const explain = useCallback(
    (e: unknown) => {
      const m = e instanceof ApiError ? signError(e.code, e.details) : signError('internal_error', {});
      return t(m.key, m.params);
    },
    [t],
  );

  useEffect(() => {
    // Opens one signing request per sheet (strict mode mounts effects twice in development).
    if (started.current) return;
    started.current = true;
    start()
      .then(async (r) => {
        setToken(r.token);
        const v = await call((api) => api.GET('/documents/signing/{token}', { params: { path: { token: r.token } } }));
        setView(v);
        setChannel(v.channels[0]?.channel ?? null);
      })
      .catch((e: unknown) => setFatal(explain(e)));
  }, [start, call, explain]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const step = async (fn: (token: string) => Promise<void>) => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await fn(token);
    } catch (e) {
      setError(explain(e));
      if (e instanceof ApiError && e.code === 'otp_invalid') {
        if (e.details.reason === 'access_expired' || e.details.reason === 'access_invalid') setReading(null);
        const v = await call((api) => api.GET('/documents/signing/{token}', { params: { path: { token } } })).catch(() => null);
        if (v) setView(v);
      }
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    step(async (tk) => {
      if (!channel) return;
      setView(await call((api) => api.POST('/documents/signing/{token}/code', { params: { path: { token: tk } }, body: { channel } })));
      setCode('');
    });
  const verify = () => step(async (tk) => setReading(await call((api) => api.POST('/documents/signing/{token}/verify', { params: { path: { token: tk } }, body: { otp: code.trim() } }))));
  const sign = () =>
    step(async (tk) => {
      if (!reading) return;
      await call((api) => api.POST('/documents/signing/{token}/sign', { params: { path: { token: tk } }, body: { accessKey: reading.accessKey, accepted: true } }));
      onSigned();
    });

  let body;
  if (fatal) body = <p role="alert">{fatal}</p>;
  else if (!view) body = <Skeleton height={200} />;
  else {
    const current = signStep(view, reading, now);
    const alert = error && (
      <p className="af-error-text" role="alert">
        {error}
      </p>
    );
    if (current === 'closed') body = <p role="status">{t(view.status === 'signed' ? 'sign.signed' : 'sign.err.cancelled')}</p>;
    else if (current === 'unavailable') body = <p role="alert">{t('sign.err.unavailable')}</p>;
    else if (current === 'read' && reading)
      body = (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void sign();
          }}
        >
          <article className="sign-reading" lang={view.locale}>
            <p className="portal-row__title">{reading.content.header.name}</p>
            <dl className="sign-facts">
              {reading.content.facts.map((f) => (
                <div key={f.label}>
                  <dt className="muted small">{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
            {reading.content.blocks.map((b, i) =>
              b.kind === 'heading' ? (
                <h3 key={i} className="portal-eyebrow">
                  {b.text}
                </h3>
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
          <Button href={reading.pdfUrl} target="_blank" rel="noopener" variant="ghost" fullWidth>
            {t('sign.pdf', { n: reading.pageCount })}
          </Button>
          <Checkbox label={reading.content.closing ?? t('sign.accept')} checked={accepted} onCheckedChange={setAccepted} required />
          <p className="muted small">{t('sign.legal')}</p>
          {alert}
          <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={!accepted}>
            {t('sign.sign')}
          </Button>
        </form>
      );
    else if (current === 'code' && view.code) {
      const wait = Math.max(0, Math.ceil((Date.parse(view.code.resendAt) - now) / 1000));
      body = (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <p>{t('sign.codeSent', { to: view.code.hint ?? '' })}</p>
          <Field label={t('sign.codeLabel')} hint={t('sign.attemptsLeft', { n: view.code.attemptsLeft })}>
            <TextInput className="code-input" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required />
          </Field>
          {alert}
          <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={code.length !== 6}>
            {t('sign.verify')}
          </Button>
          <Button type="button" variant="quiet" size="sm" disabled={wait > 0 || view.code.codesLeft === 0 || busy} onClick={() => void sendCode()}>
            {wait > 0 ? t('sign.resendIn', { s: wait }) : t('sign.resend')}
          </Button>
        </form>
      );
    } else
      body =
        view.channels.length === 0 ? (
          <p role="alert">{t('sign.noChannel')}</p>
        ) : (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode();
            }}
          >
            <p>{t('sign.codeIntro')}</p>
            <Field label={t('sign.sendTo')}>
              <RadioCardGroup value={channel ?? undefined} onValueChange={(v) => setChannel(v)} options={view.channels.map((c) => ({ value: c.channel, title: t(c.channel === 'whatsapp' ? 'sign.channel.whatsapp' : 'sign.channel.email'), description: c.hint }))} />
            </Field>
            {alert}
            <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={!channel}>
              {t('sign.sendCode')}
            </Button>
          </form>
        );
  }

  return (
    <Sheet open size="lg" onOpenChange={(o) => !o && onClose()} title={title} description={t('sign.secure')} closeLabel={t('common.close')}>
      {body}
    </Sheet>
  );
}
