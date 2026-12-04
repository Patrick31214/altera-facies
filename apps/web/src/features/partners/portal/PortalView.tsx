'use client';

import { Button, Card, DataTable, EmptyState, Icon, KpiTile, Pill } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../../founder/shared';
import { CopyField } from '../../founder/CopyField';
import { PayoutTable } from '../PartnerOverlays';
import { PartnerError, ruleChips, type Portal } from '../shared';
import { Notice } from '../../network/Notice';

/** The partner's own portal (law 13: every notification lands on a section of it). */
export function PortalView({ data }: { data: Portal }) {
  const { t, session } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const bal = data.balances.find((b) => b.currency === data.currency) ?? { currency: data.currency, pendingCents: 0, availableCents: 0, earnedCents: 0, paidOutCents: 0 };
  const canRequest = data.status === 'active' && bal.availableCents >= data.minPayoutCents && data.payoutMethod !== 'none';
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack stack--lg">
      <h1 className="af-title pt-portal__hello">{t('partners.portal.hello', { name: session?.user.displayName ?? data.displayName })}</h1>
      {data.status === 'suspended' && <Notice tone="danger">{t('partners.portal.suspended')}</Notice>}

      <div className="founder-kpis">
        <KpiTile label={t('partners.detail.available')} value={fmt.money(bal.availableCents, bal.currency)} />
        <KpiTile label={t('partners.detail.pending')} value={fmt.money(bal.pendingCents, bal.currency)} />
        <KpiTile label={t('partners.detail.earned')} value={fmt.money(bal.earnedCents, bal.currency)} />
        <KpiTile label={t('partners.detail.paidOut')} value={fmt.money(bal.paidOutCents, bal.currency)} />
      </div>

      <Card
        id="repasses"
        eyebrow={t('partners.portal.payouts')}
        actions={
          <Button size="sm" variant="ghost" href="/parceiro/repasses">
            {t('partners.payoutsOpen')}
          </Button>
        }
      >
        <div className="stack">
          {data.payoutMethod === 'none' ? <Notice tone="warn">{t('partners.portal.taxMissing')}</Notice> : <p className="small muted">{t('partners.portal.minimum', { amount: fmt.money(data.minPayoutCents, data.currency) })}</p>}
          <div className="pt-actions">
            <Button disabled={!canRequest} loading={busy} onClick={() => void run(() => call((api) => api.POST('/partner/payouts', { body: { currency: bal.currency } })))}>
              {t('partners.portal.requestPayout', { amount: fmt.money(bal.availableCents, bal.currency) })}
            </Button>
            <Button variant="ghost" href="/parceiro/ganhos">
              {t('partners.portal.statement')}
            </Button>
          </div>
          <PartnerError error={error} />
        </div>
      </Card>

      <Card
        id="links"
        eyebrow={t('partners.portal.links')}
        actions={
          data.status === 'active' ? (
            <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Plus} />} loading={busy} onClick={() => void run(() => call((api) => api.POST('/partner/links', { body: { landingPath: '/' } })))}>
              {t('partners.portal.newLink')}
            </Button>
          ) : undefined
        }
      >
        <ul className="pt-links">
          {data.links.map((l) => (
            <li key={l.id} className="pt-link">
              <CopyField label={`${l.code}${l.label ? ` · ${l.label}` : ''}`} value={l.url} />
              <span className="muted small">{t('partners.detail.linkStats', { clicks: fmt.int(l.clicks), signups: fmt.int(l.signups), sales: fmt.int(l.conversions) })}</span>
            </li>
          ))}
        </ul>
        {data.rule && (
          <p className="small muted">
            {t('partners.portal.rule')}: {ruleChips(t, fmt, data.rule).join(' → ')}
          </p>
        )}
      </Card>

      <Card id="indicacoes" eyebrow={t('partners.portal.referrals')}>
        <DataTable
          caption={t('partners.portal.referrals')}
          density="compact"
          rows={data.referrals}
          rowKey={(r) => r.id}
          empty={<EmptyState size="compact" title={t('partners.portal.noReferrals')} />}
          columns={[
            { key: 'org', header: t('partners.col.name'), cell: (r) => <strong>{r.organizationName}</strong> },
            { key: 'when', header: t('partners.payouts.col.requested'), hideOnMobile: true, cell: (r) => fmt.date(r.attributedAt) },
            { key: 'paid', header: t('partners.col.status'), cell: (r) => (r.firstPaidAt ? <Pill tone="ok">{t('partners.detail.paidInvoices', { count: r.paidInvoices })}</Pill> : <Pill tone="line">{t('partners.status.pending')}</Pill>) },
          ]}
        />
      </Card>

      <Card
        id="dados-fiscais"
        eyebrow={t('partners.portal.tax')}
        actions={
          <Button size="sm" variant="ghost" href="/parceiro/dados-fiscais">
            {t('partners.portal.editTax')}
          </Button>
        }
      >
        <dl className="pt-facts">
          <dt>{t('partners.portal.legalName')}</dt>
          <dd>{data.tax.legalName ?? '—'}</dd>
          <dt>{t('partners.portal.taxId')}</dt>
          <dd>{data.tax.taxId ?? '—'}</dd>
          <dt>{t('partners.portal.pixKey')}</dt>
          <dd>{data.tax.pixKeyHint ?? '—'}</dd>
        </dl>
      </Card>

      {data.payouts.length > 0 && (
        <Card eyebrow={t('partners.detail.payouts')}>
          <PayoutTable rows={data.payouts.slice(0, 5)} hrefOf={(p) => `/parceiro/repasses?repasse=${p.id}`} />
        </Card>
      )}
    </div>
  );
}
