'use client';

import { Icon, Pill, SimulationWatermark } from '@af/ui';
import { Sparkle } from '@af/ui/icons';
import type { CSSProperties, ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { dayLabel } from './logic';
import { RegionFace } from './RegionFace';
import type { PatientPlan } from './types';
import './beautyplan.css';

/**
 * The plan as the patient receives it (screen 5): the clinic's identity, the greeting, the goals,
 * the steps with their dates, the areas on an illustrated face ("simulação ilustrativa") and the
 * investment with the payment terms. The same component renders the clinic's preview and the
 * patient's link, so the preview is exactly what the patient sees; `actions` holds the buttons of
 * whoever is looking (approve and sign, pay), `after` what follows the plan (payments).
 */
export function PlanView({ plan, actions, after }: { plan: PatientPlan; actions?: ReactNode; after?: ReactNode }) {
  const { t, locale } = useApp();
  const fmt = useFmt();
  const money = (m: { amountCents: number; currency: string }) => fmt.money(m.amountCents, m.currency);
  const b = plan.branding;
  const style = b.accentColor ? ({ '--bp-accent': b.accentColor } as CSSProperties) : undefined;
  const { cash, card, perStep } = plan.options;

  return (
    <article className="bp-view" style={style} lang={locale}>
      <div className="bp-view__main">
        <header className="bp-view__clinic">
          {b.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL of the clinic's own logo
            <img className="bp-view__logo" src={b.logoUrl} alt="" width={40} height={40} />
          ) : (
            <span className="bp-view__initial" aria-hidden>
              {b.clinicName.trim().charAt(0).toUpperCase() || '·'}
            </span>
          )}
          <span className="bp-view__clinic-text">
            <span className="bp-view__clinic-name">{b.clinicName}</span>
            <span className="muted small">{plan.professionalName}</span>
          </span>
          {plan.validUntil && (
            <Pill size="sm" tone={plan.expired ? 'warn' : 'line'}>
              {plan.expired ? t('beautyPlan.view.expiredOn', { date: dayLabel(plan.validUntil, locale) }) : t('beautyPlan.view.validUntil', { date: dayLabel(plan.validUntil, locale) })}
            </Pill>
          )}
        </header>

        {plan.underRevision && (
          <p className="bp-note" role="status">
            {t('beautyPlan.view.underRevision')}
          </p>
        )}

        <h1 className="bp-view__headline">
          {t('beautyPlan.view.headlineA', { name: plan.patientFirstName })} <em>{t('beautyPlan.view.headlineEm')}</em> {t('beautyPlan.view.headlineB')}
        </h1>
        <p className="bp-view__title">{plan.title}</p>
        {plan.intro && <p className="bp-view__intro">{plan.intro}</p>}

        {plan.goals.length > 0 && (
          <section aria-labelledby="bp-goals">
            <h2 id="bp-goals" className="bp-eyebrow">
              {t('beautyPlan.view.goals')}
            </h2>
            <ul className="bp-goals">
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

        <section aria-labelledby="bp-steps">
          <h2 id="bp-steps" className="bp-eyebrow">
            {t('beautyPlan.view.steps')}
          </h2>
          <ol className="bp-steps">
            {plan.steps.map((s) => (
              <li key={s.id} className="bp-step">
                <span className="bp-step__when">{s.plannedFor ? dayLabel(s.plannedFor, locale) : '—'}</span>
                <span className="bp-step__body">
                  <span className="bp-step__title">{s.title}</span>
                  <span className="muted small">
                    {[s.procedureName, s.regions.map((r) => r.label).join(', ') || null, t('beautyPlan.view.sessions', { n: s.sessions })].filter(Boolean).join(' · ')}
                  </span>
                  {s.description && <span className="small">{s.description}</span>}
                  {s.sessionsDone > 0 && (
                    <span className="bp-step__progress small">
                      {s.sessionsDone >= s.sessions ? t('beautyPlan.view.stepDone') : t('beautyPlan.view.stepProgress', { done: s.sessionsDone, n: s.sessions })}
                    </span>
                  )}
                </span>
                <span className="bp-step__aside">
                  <Pill size="sm" tone={s.sessionsDone >= s.sessions ? 'ok' : 'line'}>
                    {t('beautyPlan.view.stepN', { n: s.position })}
                  </Pill>
                  <span className="small bp-num">{money(s.price)}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>

        {plan.considerations && (
          <section aria-labelledby="bp-considerations">
            <h2 id="bp-considerations" className="bp-eyebrow">
              {t('beautyPlan.view.considerations')}
            </h2>
            <p className="bp-prose">{plan.considerations}</p>
          </section>
        )}
        {plan.closingNote && <p className="bp-prose">{plan.closingNote}</p>}
        {after}
      </div>

      <aside className="bp-view__aside">
        {plan.regions.length > 0 && (
          <figure className="bp-areas">
            <figcaption className="bp-eyebrow">{t('beautyPlan.view.areas')}</figcaption>
            <SimulationWatermark placement="band" label={t('beautyPlan.view.simulation')}>
              <RegionFace regionIds={plan.regions.map((r) => r.id)} label={t('beautyPlan.view.areasAlt', { list: plan.regions.map((r) => r.label).join(', ') })} />
            </SimulationWatermark>
            <ul className="bp-chips" aria-label={t('beautyPlan.view.areasList')}>
              {plan.regions.map((r) => (
                <li key={r.id}>
                  <Pill size="sm" tone="line">
                    {r.label}
                  </Pill>
                </li>
              ))}
            </ul>
          </figure>
        )}

        <section className="bp-invest" aria-labelledby="bp-invest">
          <h2 id="bp-invest" className="bp-eyebrow">
            {t('beautyPlan.view.investment')}
          </h2>
          {plan.discount.amountCents > 0 && (
            <p className="muted small">
              {t('beautyPlan.view.totalLine', { total: money(plan.total), discount: money(plan.discount) })}
            </p>
          )}
          <p className="bp-invest__amount bp-num">{money(plan.investment)}</p>
          <ul className="bp-terms small">
            {card && card.maxInstallments > 1 && <li>{t('beautyPlan.view.card', { n: card.maxInstallments, each: money(card.installment) })}</li>}
            {card && card.maxInstallments === 1 && <li>{t('beautyPlan.view.cardOnce')}</li>}
            {cash && (
              <li>
                {cash.discountBps > 0
                  ? t('beautyPlan.view.cashDiscount', { methods: cash.methods.map((m) => t(`beautyPlan.method.${m}`)).join(' / '), price: money(cash.price), pct: fmt.pct(cash.discountBps) })
                  : t('beautyPlan.view.cash', { methods: cash.methods.map((m) => t(`beautyPlan.method.${m}`)).join(' / '), price: money(cash.price) })}
              </li>
            )}
            {perStep && <li>{t('beautyPlan.view.perStep', { n: perStep.length })}</li>}
          </ul>
          {actions && <div className="bp-invest__actions">{actions}</div>}
          <p className="muted bp-disclaimer">{t('beautyPlan.view.disclaimer')}</p>
        </section>
      </aside>
    </article>
  );
}
