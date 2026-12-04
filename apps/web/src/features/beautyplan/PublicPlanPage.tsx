'use client';

import { Button, Checkbox, Field, Logo, Pill, RadioCardGroup, Select, Skeleton, TextInput, Wordmark } from '@af/ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import type { SigningReading, SigningView } from '../documents/types';
import { secondsUntil, signingError, signingStep } from '../documents/status';
import { useFmt } from '../founder/shared';
import { PlanView } from './PlanView';
import type { PatientPlan, PayOption, PublicPay, PublicPlanStatus } from './types';
import './beautyplan.css';

/**
 * /plano/[token] — the patient's Beauty Plan link (no sign-in). The token is the documents
 * module's signing link, so one one-time code sent to the patient's own contact unlocks the plan
 * and signs it: nothing clinical is shown before the code. Then the patient reads the plan (screen 5),
 * approves and signs it, chooses how to pay and pays on the payment page of each charge.
 * Loaded in the browser, so link previews of messaging apps never count as the patient opening it.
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
  const res = await fetch(`/v1/${path}`, {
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

const asFailure = (e: unknown) => (e instanceof Failure ? e : new Failure('internal_error', {}));

export function PublicPlanPage({ token }: { token: string }) {
  const { t, locale } = useApp();
  const enc = encodeURIComponent(token);
  const [status, setStatus] = useState<PublicPlanStatus | null>(null);
  const [view, setView] = useState<SigningView | null>(null);
  const [reading, setReading] = useState<SigningReading | null>(null);
  const [plan, setPlan] = useState<PatientPlan | null>(null);
  const [fatal, setFatal] = useState<Failure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<'whatsapp' | 'email' | null>(null);
  const [code, setCode] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [changing, setChanging] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(
    () =>
      api<PublicPlanStatus>(`public/beauty-plans/${enc}`).then(async (s) => {
        setStatus(s);
        if (s.linkStatus !== 'pending') return;
        const v = await api<SigningView>(`documents/signing/${enc}`);
        setView(v);
        setChannel((c) => c ?? (v.code?.channel === 'whatsapp' || v.code?.channel === 'email' ? v.code.channel : (v.channels[0]?.channel ?? null)));
      }),
    [enc],
  );

  useEffect(() => void refresh().catch((e: unknown) => setFatal(asFailure(e))), [refresh]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const f = asFailure(e);
      const m = signingError(f.code, f.details);
      setError(
        f.code === 'conflict' && f.details.reason === 'option_locked'
          ? t('beautyPlan.err.optionLocked')
          : f.code === 'receiving_account_required'
            ? t('beautyPlan.public.payUnavailable')
            : t(m.key, m.params),
      );
      if (f.code === 'otp_invalid' && (f.details.reason === 'access_expired' || f.details.reason === 'access_invalid')) {
        setReading(null);
        setPlan(null);
      }
      await refresh().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    step(async () => {
      if (!channel) return;
      setView(await api<SigningView>(`documents/signing/${enc}/code`, { method: 'POST', body: { channel } }));
      setCode('');
      setChanging(false);
    });

  const verify = () =>
    step(async () => {
      const r = await api<SigningReading>(`documents/signing/${enc}/verify`, { method: 'POST', body: { otp: code.trim() } });
      setReading(r);
      setPlan(await api<PatientPlan>(`public/beauty-plans/${enc}/read`, { method: 'POST', body: { accessKey: r.accessKey } }));
    });

  const sign = () =>
    step(async () => {
      if (!reading) return;
      await api(`documents/signing/${enc}/sign`, { method: 'POST', body: { accessKey: reading.accessKey, accepted: true } });
      setReading(null);
      setPlan(null);
      await refresh();
    });

  const pay = (option: PayOption, installments: number | null) =>
    step(async () => {
      setStatus(await api<PublicPlanStatus>(`public/beauty-plans/${enc}/pay`, { method: 'POST', body: { option, installments } }));
    });

  const frame = (body: ReactNode) => (
    <main className="bp-public">
      <div className="bp-public__card">
        {status ? <ClinicHead status={status} /> : <BrandHead />}
        {body}
        <p className="muted small">{t('signing.secure')}</p>
      </div>
    </main>
  );
  const alert = error && (
    <p className="bp-alert" role="alert">
      {error}
    </p>
  );

  if (fatal) {
    const m = signingError(fatal.code, fatal.details);
    return frame(<p role="alert">{t(m.key, m.params)}</p>);
  }
  if (!status) return frame(<Skeleton height={220} />);

  // Signed: the plan is accepted; what is left is paying (amounts only, no clinical content).
  if (status.linkStatus === 'signed') {
    const dateTime = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));
    return frame(
      <>
        <p className="bp-ok" role="status">
          {status.accepted && status.acceptedAt ? t('beautyPlan.public.acceptedOn', { date: dateTime(status.acceptedAt) }) : t('beautyPlan.public.signedOld')}
        </p>
        {status.pay ? <PaySection pay={status.pay} busy={busy} onPay={pay} /> : <p>{t('beautyPlan.public.newerVersion')}</p>}
        {alert}
      </>,
    );
  }
  if (status.linkStatus !== 'pending') {
    return frame(<p role="status">{t(status.linkStatus === 'expired' ? 'beautyPlan.public.closed.expired' : status.linkStatus === 'locked' ? 'beautyPlan.public.closed.locked' : 'beautyPlan.public.closed.cancelled')}</p>);
  }

  // Reading: the plan, then approve and sign.
  if (plan && reading && Date.parse(reading.accessExpiresAt) > now) {
    return (
      <main className="bp-public">
        <div className="bp-public__inner">
          <PlanView
            plan={plan}
            actions={
              plan.acceptance.canAccept ? (
                <form
                  className="bp-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sign();
                  }}
                >
                  <Checkbox label={reading.content.closing ?? t('beautyPlan.public.acceptLabel')} checked={accepted} onCheckedChange={setAccepted} required />
                  <p className="muted small">{t('signing.legal')}</p>
                  {alert}
                  <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={!accepted}>
                    {t('beautyPlan.public.approve')}
                  </Button>
                  <Button href={reading.pdfUrl} target="_blank" rel="noopener" variant="ghost" fullWidth>
                    {t('signing.read.pdf', { n: reading.pageCount })}
                  </Button>
                </form>
              ) : (
                <p role="status">{plan.expired ? t('beautyPlan.public.expired') : plan.underRevision ? t('beautyPlan.view.underRevision') : t('beautyPlan.public.cannotAccept')}</p>
              )
            }
          />
          <p className="muted small">{t('signing.secure')}</p>
        </div>
      </main>
    );
  }

  if (!view) return frame(<Skeleton height={220} />);
  const current = changing ? 'channel' : signingStep(view, null, null, now);
  const intro = <p>{t('beautyPlan.public.intro', { name: status.patientFirstName, clinic: status.branding.clinicName })}</p>;

  if (current === 'unavailable') return frame(<p role="alert">{t('signing.unavailable')}</p>);
  if (current === 'code' && view.code) {
    const c = view.code;
    const wait = secondsUntil(c.resendAt, now);
    return frame(
      <form
        className="bp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void verify();
        }}
      >
        {intro}
        <p>{t('signing.codeSent', { to: c.hint ?? t(`documents.channel.${c.channel}`) })}</p>
        <Field label={t('signing.codeLabel')} hint={t('signing.attemptsLeft', { n: c.attemptsLeft })}>
          <TextInput value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required />
        </Field>
        {alert}
        <Button type="submit" variant="nacre" fullWidth loading={busy} disabled={code.length !== 6}>
          {t('beautyPlan.public.open')}
        </Button>
        <div className="bp-row">
          <Button type="button" variant="quiet" size="sm" disabled={wait > 0 || c.codesLeft === 0 || busy} onClick={() => void sendCode()}>
            {wait > 0 ? t('signing.resendIn', { s: wait }) : t('signing.resend')}
          </Button>
          {view.channels.length > 1 && (
            <Button type="button" variant="quiet" size="sm" onClick={() => setChanging(true)}>
              {t('signing.otherChannel')}
            </Button>
          )}
        </div>
      </form>,
    );
  }
  return frame(
    <>
      {intro}
      {view.channels.length === 0 ? (
        <p role="alert">{t('signing.noChannel')}</p>
      ) : (
        <form
          className="bp-form"
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
        >
          <p>{t('beautyPlan.public.codeIntro')}</p>
          <Field label={t('signing.sendTo')}>
            <RadioCardGroup value={channel ?? undefined} onValueChange={(v) => setChannel(v)} options={view.channels.map((c) => ({ value: c.channel, title: t(`documents.channel.${c.channel}`), description: c.hint }))} />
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
}

function BrandHead() {
  return (
    <span className="brand-link">
      <Logo size={24} decorative />
      <Wordmark size="sm" />
    </span>
  );
}

function ClinicHead({ status }: { status: PublicPlanStatus }) {
  const b = status.branding;
  return (
    <header className="bp-view__clinic">
      {b.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL of the clinic's own logo
        <img className="bp-view__logo" src={b.logoUrl} alt="" width={40} height={40} />
      ) : (
        <span className="bp-view__initial" aria-hidden>
          {b.clinicName.charAt(0).toUpperCase() || '·'}
        </span>
      )}
      <span className="bp-view__clinic-name">{b.clinicName}</span>
    </header>
  );
}

const CHARGE_TONE = { open: 'warn', processing: 'warn', paid: 'ok', partially_refunded: 'neutral', refunded: 'neutral', expired: 'line', canceled: 'line', disputed: 'err' } as const;

/** Choose how to pay (à vista, card in instalments, per step) and pay each open charge. */
export function PaySection({ pay, busy, onPay }: { pay: PublicPay; busy: boolean; onPay: (option: PayOption, installments: number | null) => Promise<void> }) {
  const { t } = useApp();
  const fmt = useFmt();
  const money = (m: { amountCents: number; currency: string }) => fmt.money(m.amountCents, m.currency);
  const offered = (['cash', 'card', 'per_step'] as const).filter((o) => (o === 'cash' ? pay.options.cash : o === 'card' ? pay.options.card : pay.options.perStep));
  const [option, setOption] = useState<PayOption>(pay.option ?? offered[0] ?? 'cash');
  const [installments, setInstallments] = useState(String(pay.options.card?.maxInstallments ?? 1));
  const open = pay.charges.filter((c) => c.payUrl);
  const describe = (o: PayOption) =>
    o === 'cash' && pay.options.cash
      ? t('beautyPlan.public.payCash', { price: money(pay.options.cash.price), methods: pay.options.cash.methods.map((m) => t(`beautyPlan.method.${m}`)).join(' / ') })
      : o === 'card' && pay.options.card
        ? t('beautyPlan.public.payCard', { n: pay.options.card.maxInstallments, each: money(pay.options.card.installment) })
        : t('beautyPlan.public.payPerStep', { n: pay.options.perStep?.length ?? 0 });

  return (
    <section className="bp-pay" aria-labelledby="bp-pay-title">
      <h2 id="bp-pay-title" className="bp-eyebrow">
        {t('beautyPlan.public.payTitle')}
      </h2>
      <p className="muted small">
        {t('beautyPlan.public.payStatus', { paid: money(pay.paid), total: money(pay.target ?? pay.investment) })} · {t(`beautyPlan.payment.${pay.status}`)}
      </p>
      {open.length > 0 && (
        <ul className="bp-list">
          {open.map((c) => (
            <li key={c.id} className="bp-item">
              <span className="bp-item__main">
                <span className="bp-item__title">{c.description}</span>
                <span className="muted small">
                  {money(c.amount)} · {t('beautyPlan.detail.until', { date: fmt.date(c.expiresAt) })}
                </span>
                {c.lastAttemptFailed && <span className="bp-alert small">{t('beautyPlan.detail.attemptFailed')}</span>}
              </span>
              <Button size="sm" variant="nacre" href={c.payUrl!}>
                {t('beautyPlan.public.payNow')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {pay.charges
        .filter((c) => !c.payUrl)
        .map((c) => (
          <p key={c.id} className="bp-row bp-row--between small">
            <span>
              {c.description} · {money(c.amount)}
            </span>
            <Pill size="sm" tone={CHARGE_TONE[c.status]}>
              {t(`beautyPlan.charge.${c.status}`)}
            </Pill>
          </p>
        ))}
      {pay.canPay && offered.length > 0 && (
        <form
          className="bp-form"
          onSubmit={(e) => {
            e.preventDefault();
            void onPay(option, option === 'card' ? Number(installments) : null);
          }}
        >
          <Field label={t('beautyPlan.public.chooseOption')}>
            <RadioCardGroup value={option} onValueChange={(v) => setOption(v)} options={offered.map((o) => ({ value: o, title: t(`beautyPlan.option.${o}`), description: describe(o) }))} />
          </Field>
          {option === 'card' && pay.options.card && pay.options.card.maxInstallments > 1 && (
            <Field label={t('beautyPlan.charge.installments')}>
              <Select value={installments} onValueChange={setInstallments} options={Array.from({ length: pay.options.card.maxInstallments }, (_, i) => ({ value: String(i + 1), label: `${i + 1}×` }))} />
            </Field>
          )}
          <Button type="submit" variant={open.length ? 'ghost' : 'nacre'} fullWidth loading={busy}>
            {open.length && pay.option === option ? t('beautyPlan.public.payAgain') : t('beautyPlan.public.payCreate')}
          </Button>
        </form>
      )}
    </section>
  );
}
