'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, KpiTile, Pill, PillTabs, TopBar } from '@af/ui';
import { ArrowRight, Plus } from '@phosphor-icons/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt, usePaged } from '../founder/shared';
import { KIND_PATH, StatusPill, ruleChips, type PartnerKind, type PartnerPage, type PartnersOverview } from './shared';
import '../founder/founder.css';
import './partners.css';

/** Screen 16: /founder/afiliados and /founder/parceiros — KPIs, the commission rule, the list. */
export function PartnersView({ kind, overview, first, trash }: { kind: PartnerKind; overview: PartnersOverview; first: PartnerPage; trash: boolean }) {
  const { t, can } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const base = KIND_PATH[kind];
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/founder/partners', { params: { query: { kind, cursor, limit: 50, ...(trash ? { status: 'deleted' as const } : {}) } } })));
  const manage = can('platform.partner.manage', { kind: 'platform' });
  const commission = overview.commissions[0];
  const due = overview.payoutsDue[0];
  const program = overview.program;
  const chips = overview.defaultRule ? ruleChips(t, fmt, overview.defaultRule) : [];

  return (
    <div className="page">
      <TopBar
        title={t('partners.title')}
        subtitle={t('partners.subtitle')}
        actions={
          <div className="topbar-actions">
            {manage && (
              <Button leadingIcon={<Icon icon={Plus} />} href={`${base}/novo`}>
                {kind === 'affiliate' ? t('partners.new.affiliate') : t('partners.new.partner')}
              </Button>
            )}
            <FounderTopActions />
          </div>
        }
      >
        <PillTabs
          aria-label={t('partners.title')}
          value={kind}
          onValueChange={(v) => router.push(KIND_PATH[v as PartnerKind])}
          items={[
            { value: 'affiliate', label: t('partners.tab.affiliates') },
            { value: 'partner', label: t('partners.tab.partners') },
          ]}
        />
      </TopBar>

      <div className="founder-kpis">
        <KpiTile label={kind === 'affiliate' ? t('partners.kpi.affiliates') : t('partners.kpi.partners')} value={fmt.int(overview.partners)} />
        <KpiTile label={t('partners.kpi.signups')} value={fmt.int(overview.signups)} />
        <KpiTile label={t('partners.kpi.subscriptions')} value={fmt.int(overview.subscriptions)} />
        <KpiTile label={t('partners.kpi.commissions')} value={commission ? fmt.moneyCompact(commission.earnedCents, commission.currency) : fmt.money(0)} />
      </div>

      <Card
        eyebrow={t('partners.rule.title')}
        actions={
          can('platform.commission.read', { kind: 'platform' }) ? (
            <Link href={`${base}/regras`} className="pt-define">
              <Pill tone="ink">{t('partners.rule.youDefine')}</Pill>
            </Link>
          ) : undefined
        }
      >
        {chips.length ? (
          <div className="pt-rule">
            <ol className="pt-chips" aria-label={t('partners.rule.title')}>
              {chips.map((c, i) => (
                <li key={c} className="pt-chip-item">
                  {i > 0 && <Icon icon={ArrowRight} aria-hidden="true" />}
                  <Pill tone={i === 0 ? 'line' : i === 1 ? 'toxin' : 'filler'}>{c}</Pill>
                </li>
              ))}
            </ol>
            <span className="muted small">{t('partners.rule.payment', { days: program.holdDays, min: fmt.money(program.minPayoutCents.BRL ?? program.defaultMinPayoutCents) })}</span>
          </div>
        ) : (
          <p className="small muted">{t('partners.rule.none')}</p>
        )}
      </Card>

      {due && can('platform.payout.read', { kind: 'platform' }) && (
        <Card eyebrow={t('partners.payoutsDue')} actions={<Button size="sm" variant="ghost" href={`${KIND_PATH.affiliate}/repasses?status=pending_approval`}>{t('partners.payoutsOpen')}</Button>}>
          <p className="small">{t('partners.payoutsDueBody', { count: due.count, amount: fmt.money(due.amountCents, due.currency) })}</p>
        </Card>
      )}

      <Card
        eyebrow={kind === 'partner' ? t('partners.smartPurchase') : undefined}
        actions={
          <Button size="sm" variant="ghost" href={trash ? base : `${base}?lixeira=1`}>
            {trash ? t('partners.backToList') : t('partners.trash')}
          </Button>
        }
      >
        <DataTable
          caption={kind === 'affiliate' ? t('partners.titleAffiliates') : t('partners.titlePartners')}
          rows={paged.rows}
          rowKey={(p) => p.id}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          getRowHref={(p) => `${base}/${p.id}`}
          empty={<EmptyState size="compact" title={t('partners.empty')} description={manage && !trash ? t('partners.emptyBody') : undefined} />}
          columns={[
            {
              key: 'name',
              header: kind === 'affiliate' ? t('partners.col.name') : t('partners.col.partner'),
              cell: (p) => (
                <span className="pt-name">
                  <span className="pt-avatar" aria-hidden="true">
                    {p.displayName
                      .split(/\s+/)
                      .filter((w) => /^[A-Za-zÀ-ÿ]/.test(w))
                      .slice(0, 2)
                      .map((w) => w[0])
                      .join('')
                      .toUpperCase()}
                  </span>
                  <strong>{p.displayName}</strong>
                </span>
              ),
            },
            kind === 'partner'
              ? { key: 'deal', header: t('partners.col.deal'), cell: (p) => (p.dealLabel ? <Pill tone="filler">{p.dealLabel}</Pill> : <span className="muted">—</span>) }
              : { key: 'origin', header: t('partners.col.origin'), hideOnMobile: true, cell: (p) => p.origin ?? <span className="muted">—</span> },
            { key: 'status', header: t('partners.col.status'), hideOnMobile: true, cell: (p) => <StatusPill status={p.status} deleted={p.deleted} /> },
            { key: 'clicks', header: t('partners.col.clicks'), numeric: true, hideOnMobile: true, cell: (p) => fmt.int(p.clicks) },
            { key: 'sales', header: t('partners.col.sales'), numeric: true, cell: (p) => fmt.int(p.sales) },
            { key: 'commission', header: t('partners.col.commission'), numeric: true, cell: (p) => <strong>{fmt.money(p.commissionCents, p.currency)}</strong> },
          ]}
        />
      </Card>
    </div>
  );
}
