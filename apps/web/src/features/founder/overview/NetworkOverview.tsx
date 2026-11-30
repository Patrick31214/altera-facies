'use client';

import { Card, Icon, MetricRow, Pill } from '@af/ui';
import { ArrowRight } from '@phosphor-icons/react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { paths } from '@af/sdk';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../shared';

/** Build 4 — the growth half of screen 19 (revenue per country and currency, trials, partners, payouts, support, waitlist). */
export type NetworkOverview = paths['/founder/overview/network']['get']['responses'][200]['content']['application/json'];

const overviewHref = (country: string | null) => (country ? `/founder?pais=${country}` : '/founder');

/** The country chips at the top of screen 19 ("Todos os países", BR, PT, MX…). */
export function CountryChips({ data }: { data: NetworkOverview }) {
  const { t } = useApp();
  if (data.countries.length < 2 && !data.country) return null;
  const chips = [{ code: null as string | null, label: t('fnet.allCountries') }, ...data.countries.map((c) => ({ code: c.code as string | null, label: c.code }))];
  return (
    <nav className="fnet-chips" aria-label={t('fnet.countries')}>
      {chips.map((c) => {
        const current = c.code === data.country;
        return (
          <Link key={c.code ?? 'all'} href={overviewHref(c.code)} scroll={false} className={`fnet-chip${current ? ' fnet-chip--on' : ''}`} aria-current={current ? 'page' : undefined}>
            {c.label}
          </Link>
        );
      })}
    </nav>
  );
}

function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="founder-link small" href={href}>
      {children} <Icon icon={ArrowRight} size={14} />
    </Link>
  );
}

/** Revenue per currency (never added together) with the per-country lines. */
export function RevenueByCurrency({ data }: { data: NetworkOverview }) {
  const { t } = useApp();
  const fmt = useFmt();
  if (data.mrr.length === 0) return <p className="muted small">{t('fnet.noRevenue')}</p>;
  return (
    <div className="fnet-currencies">
      {data.mrr.map((m) => {
        const change = m.previousMrrCents > 0 ? Math.round(((m.mrrCents - m.previousMrrCents) * 10_000) / m.previousMrrCents) : null;
        const countries = data.mrrByCountry.filter((c) => c.currency === m.currency);
        return (
          <section key={m.currency} className="fnet-currency" aria-label={t('fnet.revenueIn', { currency: m.currency })}>
            <div className="fnet-currency__head">
              <strong className="fnet-currency__value">{fmt.money(m.mrrCents, m.currency)}</strong>
              <Pill tone="line" size="sm">
                {m.currency}
              </Pill>
            </div>
            <p className={`small ${change === null ? 'muted' : change >= 0 ? 'fnet-up' : 'fnet-down'}`}>
              {change === null ? t('founder.overview.mrrNoPrevious') : t('founder.overview.mrrChange', { change: fmt.signedPct(change) })}
              {' · '}
              {t('fnet.subsAndTicket', { subs: fmt.int(m.subscriptions), ticket: fmt.money(m.averageTicketCents, m.currency) })}
            </p>
            {countries.length > 1 && (
              <ul className="fnet-lines">
                {countries.map((c) => (
                  <li key={c.countryCode}>
                    <Link href={overviewHref(c.countryCode)} scroll={false}>
                      {c.countryCode}
                    </Link>
                    <span>{fmt.money(c.mrrCents, c.currency)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function NetworkSections({ data }: { data: NetworkOverview }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const p = (key: string) => can(key, { kind: 'platform' });
  const pct = (bp: number | null) => (bp === null ? '—' : fmt.pct(bp));
  const amounts = (list: { currency: string; amountCents: number }[]) => (list.length ? list.map((a) => fmt.money(a.amountCents, a.currency)).join(' · ') : fmt.int(0));
  const country = data.country ? ` (${data.country})` : '';
  return (
    <div className="fnet-grid">
      <Card eyebrow={t('fnet.trials.title') + country}>
        <MetricRow label={t('fnet.trials.active')} value={fmt.int(data.trials.active)} note={data.trials.endingIn7Days ? t('fnet.trials.ending', { n: fmt.int(data.trials.endingIn7Days) }) : undefined} />
        <MetricRow label={t('fnet.trials.conversion')} value={pct(data.trials.conversionBp)} note={t('fnet.trials.conversionNote', { converted: fmt.int(data.trials.converted90d), decided: fmt.int(data.trials.decided90d) })} />
        <MetricRow label={t('fnet.churn')} value={pct(data.churn.churnBp)} note={t('fnet.churnNote', { canceled: fmt.int(data.churn.canceled30d), base: fmt.int(data.churn.base30d) })} />
        <MetricRow label={t('fnet.pastDue')} value={fmt.int(data.churn.pastDue)} />
        <MetricRow label={t('fnet.suspended')} value={fmt.int(data.churn.suspended)} />
        {p('platform.invoice.read') && <More href="/founder/cobranca?atraso=1">{t('fnet.openOverdue')}</More>}
      </Card>

      <Card eyebrow={t('fnet.partners.title')}>
        <MetricRow label={t('fnet.partners.programs')} value={t('fnet.partners.counts', { affiliates: fmt.int(data.partners.affiliates), partners: fmt.int(data.partners.partners) })} />
        <MetricRow label={t('fnet.partners.referred')} value={fmt.int(data.partners.referred90d)} note={t('fnet.partners.paid', { n: fmt.int(data.partners.paidReferrals90d) })} />
        <MetricRow label={t('fnet.partners.accrued')} value={amounts(data.partners.commissionAccrued30d)} />
        {data.partners.top.length > 0 && (
          <ol className="fnet-top" aria-label={t('fnet.partners.top')}>
            {data.partners.top.map((x) => (
              <li key={x.partnerId}>
                <Link href={`/founder/${x.kind === 'partner' ? 'parceiros' : 'afiliados'}/${x.partnerId}`}>{x.name}</Link>
                <span className="muted small">
                  {t('fnet.partners.sales', { n: fmt.int(x.sales) })}
                  {x.commission.length ? ` · ${amounts(x.commission)}` : ''}
                </span>
              </li>
            ))}
          </ol>
        )}
        {p('platform.partner.read') && <More href="/founder/afiliados">{t('fnet.partners.open')}</More>}
      </Card>

      <Card eyebrow={t('fnet.payouts.title')}>
        <MetricRow label={t('fnet.payouts.pending')} value={fmt.int(data.payouts.pendingApproval)} />
        <MetricRow label={t('fnet.payouts.approved')} value={fmt.int(data.payouts.approvedUnsent)} />
        <MetricRow label={t('fnet.payouts.due')} value={data.payouts.due.length ? data.payouts.due.map((d) => fmt.money(d.amountCents, d.currency)).join(' · ') : fmt.int(0)} />
        <MetricRow label={t('fnet.payouts.balance')} value={amounts(data.partners.balanceAvailable)} note={data.partners.balanceHeld.length ? t('fnet.payouts.held', { amount: amounts(data.partners.balanceHeld) }) : undefined} />
        {data.payouts.failed30d > 0 && (
          <Pill tone="err" size="sm">
            {t('fnet.payouts.failed', { n: fmt.int(data.payouts.failed30d) })}
          </Pill>
        )}
        {p('platform.payout.read') && <More href="/founder/afiliados/repasses">{t('fnet.payouts.open')}</More>}
      </Card>

      <Card eyebrow={t('fnet.support.title') + country}>
        <MetricRow label={t('fnet.support.open')} value={fmt.int(data.support.open)} note={data.support.unassigned ? t('fnet.support.unassigned', { n: fmt.int(data.support.unassigned) }) : undefined} />
        <MetricRow label={t('fnet.support.onTime')} value={pct(data.support.firstResponseOnTimeBp30d)} />
        <MetricRow label={t('fnet.support.median')} value={data.support.medianFirstResponseMinutes30d === null ? '—' : t('fnet.support.minutes', { n: fmt.int(data.support.medianFirstResponseMinutes30d) })} />
        <MetricRow label={t('fnet.support.rating')} value={data.support.satisfaction30d === null ? '—' : `${new Intl.NumberFormat(fmt.locale, { maximumFractionDigits: 1 }).format(data.support.satisfaction30d)} / 5`} note={t('fnet.support.ratings', { n: fmt.int(data.support.ratings30d) })} />
        {data.support.breachedOpen > 0 && (
          <Link href="/founder/suporte?vista=sla-estourado">
            <Pill tone="err" size="sm">
              {t('fnet.support.breached', { n: fmt.int(data.support.breachedOpen) })}
            </Pill>
          </Link>
        )}
        {p('platform.ticket.read') && <More href={data.support.unassigned ? '/founder/suporte?vista=sem-dono' : '/founder/suporte'}>{t('fnet.support.open_link')}</More>}
      </Card>

      <Card eyebrow={t('fnet.waitlist.title') + country}>
        {data.waitlist.available ? (
          <>
            <MetricRow label={t('fnet.waitlist.confirmed')} value={fmt.int(data.waitlist.confirmed)} note={t('fnet.waitlist.week', { n: fmt.int(data.waitlist.joined7d) })} />
            <MetricRow label={t('fnet.waitlist.pending')} value={fmt.int(data.waitlist.pending)} />
            <MetricRow label={t('fnet.waitlist.referred')} value={fmt.int(data.waitlist.referred)} />
            <MetricRow label={t('fnet.waitlist.converted')} value={fmt.int(data.waitlist.converted)} />
          </>
        ) : (
          <p className="muted small">{t('fnet.waitlist.none')}</p>
        )}
        {p('platform.site.read') && <More href={`/founder/pre-lancamento?aba=lista${data.country ? `&pais=${data.country}` : ''}`}>{t('fnet.waitlist.open')}</More>}
      </Card>
    </div>
  );
}
