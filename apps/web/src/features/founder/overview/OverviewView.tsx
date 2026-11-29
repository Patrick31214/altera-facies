'use client';

import { BRAND_NAME } from '@af/config/brand';
import { AreaChart, Button, Card, Emph, EmptyState, Icon, KpiTile, MetricRow, Pill, SpendBar, Theme, TopBar } from '@af/ui';
import { ArrowRight, Pause } from '@phosphor-icons/react';
import Link from 'next/link';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApp } from '@/lib/app-context';
import { actionLabel, auditEventHref, isReadAction } from '../activity';
import { useFmt } from '../shared';
import type { Overview } from '../types';
import { KillSwitchButton } from '../spend/KillSwitchButton';
import '../founder.css';

/** Screen 19: the Founder's overview in the dark theatre theme. Real numbers only. */
export function OverviewView({ data }: { data: Overview | null }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  return (
    <Theme theme="theatre" className="founder-theatre">
      <div className="page">
        <TopBar
          title={
            <>
              {t('founder.overview.titleA')} <Emph>{t('founder.overview.titleB')}</Emph>
            </>
          }
          actions={<FounderTopActions />}
        />
        {!data ? (
          <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
        ) : (
          <>
            <div className="founder-kpis">
              <KpiTile
                label={t('founder.overview.mrr')}
                value={fmt.moneyCompact(data.mrrCents)}
                caption={data.mrrChangeBp === null ? t('founder.overview.mrrNoPrevious') : t('founder.overview.mrrChange', { change: fmt.signedPct(data.mrrChangeBp) })}
                captionTone={data.mrrChangeBp === null ? 'muted' : data.mrrChangeBp >= 0 ? 'ok' : 'danger'}
              />
              <KpiTile
                label={t('founder.overview.activeClinics')}
                value={fmt.int(data.activeSubscriptions + data.trialingSubscriptions)}
                caption={t('founder.overview.activeClinicsCaption', { count: fmt.int(data.newOrganizations30d), trialing: fmt.int(data.trialingSubscriptions) })}
                captionTone={data.newOrganizations30d > 0 ? 'ok' : 'muted'}
              />
              <KpiTile
                label={t('founder.overview.churn')}
                value={data.churn30dBp === null ? '—' : fmt.pct(data.churn30dBp)}
                caption={data.churn30dBp === null ? t('founder.overview.churnNoBase') : t('founder.overview.churnCaption')}
                captionTone={data.churn30dBp !== null && data.churn30dBp > 300 ? 'danger' : 'muted'}
              />
              <KpiTile label={t('founder.overview.ticket')} value={fmt.money(data.averageTicketCents)} caption={t('founder.overview.ticketCaption')} />
            </div>

            <div className="founder-overview-grid">
              <Card eyebrow={t('founder.overview.revenueChart')} className="founder-chart-card">
                <AreaChart
                  title={t('founder.overview.revenueChart')}
                  data={data.mrrHistory.map((m) => ({ label: fmt.month(m.month), value: m.mrrCents }))}
                  formatValue={(v) => fmt.moneyCompact(v)}
                  unit={t('founder.overview.chartUnit')}
                  height={260}
                />
                <PlanMix mix={data.planMix} total={data.mrrCents} />
              </Card>

              <div className="stack">
                <Card
                  id="gastos"
                  eyebrow={t('founder.overview.spendTitle')}
                  actions={
                    can('platform.kill_switch.manage', { kind: 'platform' }) ? (
                      <KillSwitchButton active={data.spend.paused} size="sm" />
                    ) : undefined
                  }
                >
                  <div className="stack">
                    {data.spend.paused && (
                      <div className="founder-paused" role="status">
                        <Pill tone="err" size="sm" icon={<Icon icon={Pause} />}>
                          {t('founder.spend.pausedPill')}
                        </Pill>
                        <p className="small">{t('founder.spend.pausedReason', { reason: data.spend.pausedReason ?? '—' })}</p>
                      </div>
                    )}
                    <SpendRow label={t('founder.overview.today')} used={data.spend.todayCostCents} limit={data.spend.dayLimitCents} />
                    <SpendRow label={t('founder.overview.month')} used={data.spend.monthCostCents} limit={data.spend.monthLimitCents} />
                    <p className="muted small">{t('founder.overview.nothingStartsAlone')}</p>
                    <Link className="founder-link small" href="/founder/gastos">
                      {t('founder.overview.openSpend')} <Icon icon={ArrowRight} size={14} />
                    </Link>
                  </div>
                </Card>

                <Card eyebrow={t('founder.overview.whatsappTitle', { brand: BRAND_NAME.split(' ')[0] ?? BRAND_NAME })}>
                  <div>
                    <MetricRow label={t('founder.overview.waCost')} value={fmt.money(data.whatsapp.monthCostCents)} />
                    <MetricRow label={t('founder.overview.waCharged')} value={fmt.money(data.whatsapp.monthChargedCents)} />
                    <MetricRow label={t('founder.overview.waMessages')} value={fmt.int(data.whatsapp.monthMessages)} />
                    <MetricRow
                      label={t('founder.overview.waMargin')}
                      value={
                        data.whatsapp.monthChargedCents > 0
                          ? fmt.pct(Math.round(((data.whatsapp.monthChargedCents - data.whatsapp.monthCostCents) * 10_000) / data.whatsapp.monthChargedCents))
                          : '—'
                      }
                    />
                  </div>
                  <RecentActivity items={data.recentActivity} />
                </Card>
              </div>
            </div>
          </>
        )}
      </div>
    </Theme>
  );
}

function SpendRow({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const { t } = useApp();
  const fmt = useFmt();
  if (limit === null) {
    return <MetricRow label={label} value={fmt.money(used)} note={t('founder.spend.noLimit')} />;
  }
  return <SpendBar label={label} used={used} limit={limit} format={(v) => fmt.money(v)} />;
}

const MIX_TONES = ['toxin', 'filler', 'pearl', 'amber', 'vein', 'muted'] as const;

function PlanMix({ mix, total }: { mix: Overview['planMix']; total: number }) {
  const { t } = useApp();
  const fmt = useFmt();
  if (total <= 0 || mix.length === 0) return <p className="muted small">{t('founder.overview.mixEmpty')}</p>;
  // Up to five plans by revenue; the rest grouped (the mockup's "Estudante e promoções").
  const top = mix.slice(0, 5);
  const restCents = mix.slice(5).reduce((a, m) => a + m.mrrCents, 0);
  const parts = [
    ...top.map((m) => ({ key: m.planId, name: m.planName, cents: m.mrrCents })),
    ...(restCents > 0 ? [{ key: 'rest', name: t('founder.overview.mixOthers'), cents: restCents }] : []),
  ];
  const summary = parts.map((p) => `${p.name} ${fmt.pct(Math.round((p.cents * 10_000) / total), 0)}`).join(', ');
  return (
    <div className="founder-mix">
      <div className="founder-mix__bar" role="img" aria-label={t('founder.overview.mixLabel', { summary })}>
        {parts.map((p, i) => (
          <span key={p.key} className={`founder-mix__seg founder-tone--${MIX_TONES[i % MIX_TONES.length]}`} style={{ flexGrow: p.cents }} />
        ))}
      </div>
      <ul className="founder-mix__legend" aria-hidden="true">
        {parts.map((p, i) => (
          <li key={p.key}>
            <span className={`founder-dot founder-tone--${MIX_TONES[i % MIX_TONES.length]}`} />
            {p.name} {fmt.pct(Math.round((p.cents * 10_000) / total), 0)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RecentActivity({ items }: { items: Overview['recentActivity'] }) {
  const { t } = useApp();
  const fmt = useFmt();
  const news = items.filter((a) => !isReadAction(a.action));
  return (
    <section className="founder-now" aria-labelledby="founder-now-h">
      <h3 id="founder-now-h" className="af-eyebrow">
        {t('founder.overview.now')}
      </h3>
      {news.length === 0 ? (
        <p className="muted small">{t('founder.overview.nowEmpty')}</p>
      ) : (
        <ul className="founder-now__list">
          {news.map((a) => {
            const key = actionLabel(a.action);
            return (
              <li key={a.id}>
                <Link href={auditEventHref(a)} className="founder-now__item">
                  <span>
                    <strong>{a.actorName ?? (a.action === 'team.invitation.accept' ? t('founder.overview.invitee') : t('founder.audit.system'))}</strong> {key ? t(key) : a.action}
                    {a.organizationName ? ` · ${a.organizationName}` : ''}
                  </span>
                  <span className="muted small">{fmt.date(a.occurredAt)} {fmt.time(a.occurredAt)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="quiet" size="sm" href="/founder/auditoria" trailingIcon={<Icon icon={ArrowRight} />}>
        {t('founder.overview.openAudit')}
      </Button>
    </section>
  );
}
