'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, Icon, Pill, RadioCardGroup, Select, Sheet, SimulationWatermark, Skeleton, useToast } from '@af/ui';
import { Sparkle } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePortal } from '@/lib/portal';
import { calendarDay, CHARGE_TONE, formatMoney, planOptions, signError, type PayOption, type PortalPlan } from '@/lib/records';
import { SignSheet } from '../sign/SignSheet';
import { RegionFace } from './RegionFace';

/**
 * One Beauty Plan in the portal ("Meu plano", screen 5 in the patient's hands), over the plans list
 * with its own URL (`?plano=<id>`): the clinic's identity, the goals, the steps with their progress,
 * the areas on an illustrated face ("simulação ilustrativa"), the investment and the payment terms.
 * "Aprovar e assinar" opens the signature over it (`?assinar=<id>`); once approved, the patient
 * chooses how to pay and pays each charge on its payment page.
 */
export function PlanSheet({ patientId, planId, onClose }: { patientId: string; planId: string; onClose: () => void }) {
  const { t, locale, call } = usePortal();
  const router = useRouter();
  const toast = useToast();
  const signing = useParamOverlay('assinar');
  const [plan, setPlan] = useState<PortalPlan | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [option, setOption] = useState<PayOption | null>(null);
  const [installments, setInstallments] = useState<string | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/portal/patients/{patientId}/beauty-plans/{planId}', { params: { path: { patientId, planId } } })).then(
        (p) => setPlan(p),
        (e: unknown) => setFailed(errorText(t, e)),
      ),
    [call, patientId, planId, t],
  );
  useEffect(() => void load(), [load]);

  const startSigning = useCallback(() => call((api, idem) => api.POST('/portal/patients/{patientId}/beauty-plans/{planId}/sign', { params: { path: { patientId, planId } }, body: {}, headers: idem })), [call, patientId, planId]);

  const money = (m: { amountCents: number; currency: string }) => formatMoney(m.amountCents, m.currency, locale);

  const pay = async (chosen: PayOption, n: number | null) => {
    setBusy(true);
    try {
      await call((api, idem) => api.POST('/portal/patients/{patientId}/beauty-plans/{planId}/pay', { params: { path: { patientId, planId } }, body: { option: chosen, installments: n }, headers: idem }));
      toast.success(t('plan.payReady'));
      await load();
      router.refresh();
    } catch (e) {
      toast.error(
        e instanceof ApiError && e.code === 'receiving_account_required'
          ? t('plan.payUnavailable')
          : e instanceof ApiError && e.code === 'conflict'
            ? t(signError(e.code, e.details).key)
            : errorText(t, e),
      );
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (failed) body = <p role="alert">{failed}</p>;
  else if (!plan) body = <Skeleton height={420} />;
  else {
    const b = plan.branding;
    const style = b.accentColor ? ({ '--bp-accent': b.accentColor } as CSSProperties) : undefined;
    const offered = planOptions(plan.options);
    const chosen = option ?? plan.payment.option ?? offered[0] ?? null;
    const card = plan.options.card;
    const n = installments ?? String(card?.maxInstallments ?? 1);
    const open = plan.payment.charges.filter((c) => c.payUrl);
    body = (
      <article className="plan" style={style} lang={locale}>
        <header className="plan-clinic">
          {b.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL of the clinic's own logo
            <img className="plan-clinic__logo" src={b.logoUrl} alt="" width={40} height={40} />
          ) : (
            <span className="plan-clinic__logo plan-clinic__initial" aria-hidden>
              {b.clinicName.charAt(0).toUpperCase() || '·'}
            </span>
          )}
          <span className="portal-row__text">
            <span className="portal-row__title">{b.clinicName}</span>
            <span className="muted small">{plan.professionalName}</span>
          </span>
          {plan.validUntil && <Pill size="sm" tone={plan.expired ? 'warn' : 'line'}>{t(plan.expired ? 'plan.expiredOn' : 'plan.validUntil', { date: calendarDay(plan.validUntil, locale) })}</Pill>}
        </header>
        {plan.underRevision && (
          <p className="plan-note" role="status">
            {t('plan.underRevision')}
          </p>
        )}
        <h2 className="plan-headline">
          {t('plan.headlineA', { name: plan.patientFirstName })} <em>{t('plan.headlineEm')}</em> {t('plan.headlineB')}
        </h2>
        <p className="portal-row__title">{plan.title}</p>
        {plan.intro && <p className="plan-prose">{plan.intro}</p>}
        {plan.goals.length > 0 && (
          <section className="stack">
            <h3 className="portal-eyebrow">{t('plan.goals')}</h3>
            <ul className="plan-goals">
              {plan.goals.map((g, i) => (
                <li key={i}>
                  <Icon icon={Sparkle} size={16} />
                  <span>
                    {g.title}
                    {g.description && <span className="muted small"> — {g.description}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="stack">
          <h3 className="portal-eyebrow">{t('plan.steps')}</h3>
          <ol className="plan-steps">
            {plan.steps.map((s) => (
              <li key={s.id} className="plan-step">
                <span className="muted small">{s.plannedFor ? calendarDay(s.plannedFor, locale) : '—'}</span>
                <span className="portal-row__text">
                  <span className="portal-row__title">{s.title}</span>
                  <span className="muted small">{[s.procedureName, s.regions.map((r) => r.label).join(', ') || null, t('plan.sessions', { n: s.sessions })].filter(Boolean).join(' · ')}</span>
                  {s.description && <span className="small">{s.description}</span>}
                  {s.sessionsDone > 0 && <span className="small plan-done">{s.sessionsDone >= s.sessions ? t('plan.stepDone') : t('plan.stepProgress', { done: s.sessionsDone, n: s.sessions })}</span>}
                </span>
                <span className="plan-step__aside">
                  <Pill size="sm" tone={s.sessionsDone >= s.sessions ? 'ok' : 'line'}>
                    {t('plan.stepN', { n: s.position })}
                  </Pill>
                  <span className="small">{money(s.price)}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
        {plan.regions.length > 0 && (
          <figure className="plan-areas">
            <figcaption className="portal-eyebrow">{t('plan.areas')}</figcaption>
            <SimulationWatermark placement="band" label={t('plan.simulation')}>
              <RegionFace regionIds={plan.regions.map((r) => r.id)} label={t('plan.areasAlt', { list: plan.regions.map((r) => r.label).join(', ') })} />
            </SimulationWatermark>
          </figure>
        )}
        {plan.considerations && (
          <section className="stack">
            <h3 className="portal-eyebrow">{t('plan.considerations')}</h3>
            <p className="plan-prose">{plan.considerations}</p>
          </section>
        )}
        {plan.closingNote && <p className="plan-prose">{plan.closingNote}</p>}

        <section className="plan-invest" aria-labelledby="plan-invest">
          <h3 id="plan-invest" className="portal-eyebrow">
            {t('plan.investment')}
          </h3>
          {plan.discount.amountCents > 0 && <p className="muted small">{t('plan.totalLine', { total: money(plan.total), discount: money(plan.discount) })}</p>}
          <p className="plan-invest__amount">{money(plan.investment)}</p>
          <ul className="plan-terms small">
            {card && card.maxInstallments > 1 && <li>{t('plan.card', { n: card.maxInstallments, each: money(card.installment) })}</li>}
            {plan.options.cash && <li>{t('plan.cash', { price: money(plan.options.cash.price) })}</li>}
            {plan.options.perStep && <li>{t('plan.perStep', { n: plan.options.perStep.length })}</li>}
          </ul>
          {plan.acceptance.accepted ? (
            <p className="plan-done" role="status">
              {t('plan.accepted', { n: plan.acceptance.acceptedVersion ?? plan.version })}
            </p>
          ) : plan.acceptance.canAccept ? (
            <Button variant="nacre" fullWidth onClick={() => signing.open(plan.planId)}>
              {t('plan.approve')}
            </Button>
          ) : (
            plan.expired && <p role="status">{t('plan.expired')}</p>
          )}
          <p className="muted small">{t('plan.disclaimer')}</p>
        </section>

        {(plan.payment.canPay || plan.payment.charges.length > 0) && (
          <section className="plan-invest" aria-labelledby="plan-pay">
            <h3 id="plan-pay" className="portal-eyebrow">
              {t('plan.payTitle')}
            </h3>
            <p className="muted small">
              {t('plan.payStatus', { paid: money(plan.payment.paid), total: money(plan.payment.target ?? plan.investment) })}
              {plan.payment.credit.amountCents > 0 && ` · ${t('plan.credit', { amount: money(plan.payment.credit) })}`}
            </p>
            {plan.payment.charges.length > 0 && (
              <ul className="portal-list">
                {plan.payment.charges.map((c) => (
                  <li key={c.id} className="portal-row">
                    <span className="portal-row__text">
                      <span className="portal-row__title">{c.description}</span>
                      <span className="portal-row__meta">{money(c.amount)}</span>
                      {c.lastAttemptFailed && <span className="af-error-text small">{t('payments.attemptFailed')}</span>}
                    </span>
                    {c.payUrl ? (
                      <Button size="sm" variant="nacre" href={c.payUrl}>
                        {t('payments.pay')}
                      </Button>
                    ) : (
                      <Pill size="sm" tone={CHARGE_TONE[c.status]}>
                        {t(`payments.status.${c.status}`)}
                      </Pill>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {plan.payment.canPay && chosen && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void pay(chosen, chosen === 'card' ? Number(n) : null);
                }}
              >
                <Field label={t('plan.chooseOption')}>
                  <RadioCardGroup
                    value={chosen}
                    onValueChange={(v) => setOption(v)}
                    options={offered.map((o) => ({
                      value: o,
                      title: t(`plan.option.${o}`),
                      description:
                        o === 'cash' && plan.options.cash
                          ? t('plan.cash', { price: money(plan.options.cash.price) })
                          : o === 'card' && card
                            ? t('plan.card', { n: card.maxInstallments, each: money(card.installment) })
                            : t('plan.perStep', { n: plan.options.perStep?.length ?? 0 }),
                    }))}
                  />
                </Field>
                {chosen === 'card' && card && card.maxInstallments > 1 && (
                  <Field label={t('plan.installments')}>
                    <Select value={n} onValueChange={setInstallments} options={Array.from({ length: card.maxInstallments }, (_, i) => ({ value: String(i + 1), label: `${i + 1}×` }))} />
                  </Field>
                )}
                <Button type="submit" variant={open.length ? 'ghost' : 'nacre'} fullWidth loading={busy}>
                  {open.length && plan.payment.option === chosen ? t('plan.payAgain') : t('plan.payCreate')}
                </Button>
              </form>
            )}
          </section>
        )}
      </article>
    );
  }

  return (
    <>
      <Sheet open size="lg" onOpenChange={(o) => !o && onClose()} title={t('plan.sheetTitle')} closeLabel={t('common.close')}>
        {body}
      </Sheet>
      {plan && signing.value === plan.planId && (
        <SignSheet
          title={t('plan.signTitle')}
          start={startSigning}
          onClose={signing.close}
          onSigned={() => {
            signing.close();
            toast.success(t('plan.signed'));
            void load();
            router.refresh();
          }}
        />
      )}
    </>
  );
}
