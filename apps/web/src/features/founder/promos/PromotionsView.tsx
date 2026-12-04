'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, IconButton, Pill, PillTabs, TopBar, Tooltip, useToast } from '@af/ui';
import { ArrowCounterClockwise, Copy, LinkSimple, Pause, Play, Plus, Ticket, Trash } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../shared';
import { useBenefit } from '../PlanStatusPill';
import { ReasonModal } from '../ReasonModal';
import type { Plan, PromoCode, PromoCodePage, PromoLink, RedemptionPage } from '../types';
import '../founder.css';

export type CodesView = 'atuais' | 'arquivados' | 'lixeira';

/** /founder/promocoes: promo codes, promo links (with conversion) and the redemption history. */
export function PromotionsView({
  codesView,
  linksTrash,
  codes,
  links,
  redemptions,
  plans,
}: {
  codesView: CodesView;
  linksTrash: boolean;
  codes: PromoCodePage;
  links: readonly PromoLink[];
  redemptions: RedemptionPage;
  plans: readonly Plan[];
}) {
  const { t, can } = useApp();
  const manage = can('platform.promo.manage', { kind: 'platform' });
  return (
    <div className="page">
      <TopBar
        title={t('founder.promos.title')}
        subtitle={t('founder.promos.subtitle')}
        actions={
          <div className="topbar-actions">
            {manage && (
              <Button variant="ghost" leadingIcon={<Icon icon={LinkSimple} />} href="/founder/promocoes/links/novo">
                {t('founder.promo.newLink')}
              </Button>
            )}
            {manage && (
              <Button leadingIcon={<Icon icon={Plus} />} href="/founder/promocoes/codigos/novo">
                {t('founder.promo.newCode')}
              </Button>
            )}
            <FounderTopActions />
          </div>
        }
      />
      <CodesSection view={codesView} first={codes} plans={plans} />
      <LinksSection links={links} trash={linksTrash} plans={plans} />
      <RedemptionsSection first={redemptions} />
    </div>
  );
}

function useQueryNav() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (changes: Record<string, string | null>, hash?: string) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') q.delete(k);
      else q.set(k, v);
    }
    const s = q.toString();
    router.push(`${pathname}${s ? `?${s}` : ''}${hash ? `#${hash}` : ''}`, { scroll: false });
  };
}

function CodesSection({ view, first, plans }: { view: CodesView; first: PromoCodePage; plans: readonly Plan[] }) {
  const { t } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const benefit = useBenefit();
  const nav = useQueryNav();
  const apiView = view === 'lixeira' ? 'deleted' : view === 'arquivados' ? 'archived' : 'current';
  const paged = usePaged(first, async (cursor) => {
    return unwrap(api.GET('/founder/promo-codes', { params: { query: { view: apiView, cursor, limit: 50 } } }));
  });
  const planName = (id: string) => plans.find((p) => p.id === id)?.name ?? '—';
  const statusTone = { active: 'ok', paused: 'warn', archived: 'line' } as const;
  const statusLabel = { active: 'founder.promo.status.active', paused: 'founder.promo.status.paused', archived: 'founder.promo.status.archived' } as const;

  return (
    <Card
      id="codigos"
      eyebrow={t('founder.promos.codes')}
      icon={<Icon icon={Ticket} />}
      actions={
        <PillTabs
          aria-label={t('founder.promos.codesViews')}
          size="sm"
          value={view}
          onValueChange={(v) => nav({ codigos: v === 'atuais' ? null : v }, 'codigos')}
          items={[
            { value: 'atuais', label: t('founder.plans.view.current') },
            { value: 'arquivados', label: t('founder.plans.view.archived') },
            { value: 'lixeira', label: t('founder.plans.view.trash') },
          ]}
        />
      }
    >
      <DataTable
        caption={t('founder.promos.codes')}
        rows={paged.rows}
        rowKey={(c) => c.id}
        nextCursor={paged.nextCursor}
        onLoadMore={() => void paged.loadMore()}
        loadingMore={paged.loadingMore}
        getRowHref={(c) => `/founder/promocoes/codigos/${c.id}`}
        empty={<EmptyState size="compact" title={view === 'lixeira' ? t('founder.promos.codesTrashEmpty') : t('founder.promo.noCodes')} />}
        columns={[
          { key: 'code', header: t('founder.promo.col.code'), cell: (c: PromoCode) => <span className="founder-code">{c.code}</span> },
          { key: 'benefit', header: t('founder.promo.col.benefit'), cell: (c) => benefit(c) },
          {
            key: 'uses',
            header: t('founder.promo.col.uses'),
            numeric: true,
            cell: (c) => (c.maxRedemptions === null ? fmt.int(c.redemptionsCount) : `${fmt.int(c.redemptionsCount)}/${fmt.int(c.maxRedemptions)}`),
          },
          {
            key: 'validity',
            header: t('founder.promo.col.validity'),
            hideOnMobile: true,
            cell: (c) =>
              c.validFrom && c.validUntil
                ? `${fmt.date(c.validFrom)} – ${fmt.date(c.validUntil)}`
                : c.validUntil
                  ? t('founder.promo.until', { date: fmt.date(c.validUntil) })
                  : c.validFrom
                    ? t('founder.promo.from', { date: fmt.date(c.validFrom) })
                    : t('founder.promo.noEnd'),
          },
          {
            key: 'plans',
            header: t('founder.promo.col.plans'),
            hideOnMobile: true,
            cell: (c) => (c.planIds.length === 0 ? t('founder.promo.allPlansShort') : c.planIds.map(planName).join(', ')),
          },
          {
            key: 'rules',
            header: t('founder.promo.col.rules'),
            hideOnMobile: true,
            cell: (c) =>
              [t('founder.promo.perCustomerShort', { count: c.perCustomerLimit }), c.firstPurchaseOnly ? t('founder.promo.firstPurchaseShort') : null].filter(Boolean).join(' · '),
          },
          { key: 'links', header: t('founder.promo.col.links'), numeric: true, hideOnMobile: true, cell: (c) => fmt.int(c.linksCount) },
          {
            key: 'status',
            header: t('founder.promo.col.status'),
            cell: (c) =>
              c.deleted ? (
                <Pill size="sm" tone="line">
                  {t('founder.plan.status.deleted')}
                </Pill>
              ) : (
                <Pill size="sm" tone={statusTone[c.status]}>
                  {t(statusLabel[c.status])}
                </Pill>
              ),
          },
        ]}
      />
      <ActionError error={paged.error} />
    </Card>
  );
}

function LinksSection({ links, trash, plans }: { links: readonly PromoLink[]; trash: boolean; plans: readonly Plan[] }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useFmt();
  const nav = useQueryNav();
  const manage = can('platform.promo.manage', { kind: 'platform' });
  const rows = links.filter((l) => l.deleted === trash);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<PromoLink | null>(null);

  const update = async (link: PromoLink, body: { status?: 'active' | 'paused'; deleted?: boolean; reason?: string }, message: string) => {
    setBusy(link.id);
    setError(null);
    try {
      await call((api) => api.PATCH('/founder/promo-links/{promoLinkId}', { params: { path: { promoLinkId: link.id } }, body }));
      toast.success(message);
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('founder.promo.linkCopied'));
    } catch {
      toast.error(t('founder.err.copy'));
    }
  };

  const tags = (l: PromoLink) =>
    [
      l.ref ? `ref=${l.ref}` : null,
      l.utmSource ? `utm_source=${l.utmSource}` : null,
      l.utmMedium ? `utm_medium=${l.utmMedium}` : null,
      l.utmCampaign ? `utm_campaign=${l.utmCampaign}` : null,
      l.utmContent ? `utm_content=${l.utmContent}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <Card
      id="links"
      eyebrow={t('founder.promos.links')}
      icon={<Icon icon={LinkSimple} />}
      actions={
        <PillTabs
          aria-label={t('founder.promos.linksViews')}
          size="sm"
          value={trash ? 'lixeira' : 'atuais'}
          onValueChange={(v) => nav({ links: v === 'lixeira' ? 'lixeira' : null }, 'links')}
          items={[
            { value: 'atuais', label: t('founder.plans.view.current') },
            { value: 'lixeira', label: t('founder.plans.view.trash') },
          ]}
        />
      }
    >
      <DataTable
        caption={t('founder.promos.links')}
        rows={rows}
        rowKey={(l) => l.id}
        empty={<EmptyState size="compact" title={trash ? t('founder.promos.linksTrashEmpty') : t('founder.promos.linksEmpty')} />}
        columns={[
          {
            key: 'slug',
            header: t('founder.promo.col.link'),
            cell: (l: PromoLink) => (
              <span className="founder-cell-stack" id={`link-${l.id}`}>
                <span className="founder-code">{l.code}</span>
                <span className="founder-mono muted">{l.url}</span>
              </span>
            ),
          },
          { key: 'plan', header: t('founder.promo.col.plan'), hideOnMobile: true, cell: (l) => (l.planId ? (plans.find((p) => p.id === l.planId)?.name ?? '—') : t('founder.promo.anyPlan')) },
          { key: 'tags', header: t('founder.promo.col.tags'), hideOnMobile: true, cell: (l) => <span className="small">{tags(l) || '—'}</span> },
          { key: 'clicks', header: t('founder.promo.col.clicks'), numeric: true, cell: (l) => fmt.int(l.clicks) },
          { key: 'conversions', header: t('founder.promo.col.conversions'), numeric: true, cell: (l) => fmt.int(l.conversions) },
          { key: 'rate', header: t('founder.promo.col.rate'), numeric: true, cell: (l) => (l.conversionRateBp === null ? '—' : fmt.pct(l.conversionRateBp)) },
          {
            key: 'status',
            header: t('founder.promo.col.status'),
            cell: (l) => (
              <Pill size="sm" tone={l.deleted ? 'line' : l.status === 'active' ? 'ok' : 'warn'}>
                {l.deleted ? t('founder.plan.status.deleted') : l.status === 'active' ? t('founder.promo.status.active') : t('founder.promo.status.paused')}
              </Pill>
            ),
          },
          {
            key: 'actions',
            header: <span className="visually-hidden">{t('founder.actions')}</span>,
            align: 'end',
            cell: (l) => (
              <span className="founder-cell-actions">
                <Tooltip content={t('common.copy')}>
                  <IconButton icon={<Icon icon={Copy} />} aria-label={t('founder.promo.copyLink', { code: l.code })} size="sm" onClick={() => void copy(l.url)} />
                </Tooltip>
                {manage && !l.deleted && (
                  <Tooltip content={l.status === 'active' ? t('founder.promo.pauseLink') : t('founder.promo.activateLink')}>
                    <IconButton
                      icon={<Icon icon={l.status === 'active' ? Pause : Play} />}
                      aria-label={l.status === 'active' ? t('founder.promo.pauseLink') : t('founder.promo.activateLink')}
                      size="sm"
                      disabled={busy === l.id}
                      onClick={() =>
                        void update(l, { status: l.status === 'active' ? 'paused' : 'active' }, l.status === 'active' ? t('founder.promo.linkPaused') : t('founder.promo.linkActivated'))
                      }
                    />
                  </Tooltip>
                )}
                {manage && !l.deleted && (
                  <Tooltip content={t('common.delete')}>
                    <IconButton icon={<Icon icon={Trash} />} aria-label={t('founder.promo.deleteLink', { code: l.code })} size="sm" onClick={() => setDeleting(l)} />
                  </Tooltip>
                )}
                {manage && l.deleted && (
                  <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowCounterClockwise} />} loading={busy === l.id} onClick={() => void update(l, { deleted: false }, t('founder.promo.linkRestored'))}>
                    {t('common.restore')}
                  </Button>
                )}
              </span>
            ),
          },
        ]}
      />
      <ActionError error={error} />
      <ReasonModal
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        danger
        title={t('founder.promo.deleteLinkTitle')}
        description={t('common.trashNote')}
        confirmLabel={t('common.delete')}
        onConfirm={async (reason) => {
          if (!deleting) return;
          await call((api) => api.PATCH('/founder/promo-links/{promoLinkId}', { params: { path: { promoLinkId: deleting.id } }, body: { deleted: true, reason } }));
          toast.success(t('founder.promo.linkDeleted'));
          router.refresh();
        }}
      />
    </Card>
  );
}

function RedemptionsSection({ first }: { first: RedemptionPage }) {
  const { t } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const benefit = useBenefit();
  const paged = usePaged(first, async (cursor) => {
    return unwrap(api.GET('/founder/redemptions', { params: { query: { cursor, limit: 50 } } }));
  });
  const statusLabel = { active: 'founder.promo.redemption.active', completed: 'founder.promo.redemption.completed', voided: 'founder.promo.redemption.voided' } as const;
  return (
    <Card id="resgates" eyebrow={t('founder.promos.redemptions')}>
      <DataTable
        caption={t('founder.promos.redemptions')}
        rows={paged.rows}
        rowKey={(r) => r.id}
        nextCursor={paged.nextCursor}
        onLoadMore={() => void paged.loadMore()}
        loadingMore={paged.loadingMore}
        empty={<EmptyState size="compact" title={t('founder.promos.redemptionsEmpty')} />}
        columns={[
          { key: 'date', header: t('founder.promo.col.date'), cell: (r) => fmt.dateTime(r.redeemedAt) },
          { key: 'code', header: t('founder.promo.col.code'), cell: (r) => <span className="founder-code">{r.code}</span> },
          {
            key: 'org',
            header: t('founder.promo.col.clinic'),
            cell: (r) => (
              <Link className="founder-link" href={`/founder/clinicas/${r.organizationId}`}>
                {r.organizationName}
              </Link>
            ),
          },
          { key: 'plan', header: t('founder.promo.col.plan'), hideOnMobile: true, cell: (r) => r.planName },
          { key: 'benefit', header: t('founder.promo.col.benefit'), hideOnMobile: true, cell: (r) => benefit({ ...r, percentBp: r.percentBp, amountOffCents: r.amountOffCents }) },
          { key: 'via', header: t('founder.promo.col.via'), hideOnMobile: true, cell: (r) => (r.promoLinkId ? t('founder.promo.viaLink') : t('founder.promo.viaCode')) },
          {
            key: 'status',
            header: t('founder.promo.col.status'),
            cell: (r) => (
              <Pill size="sm" tone={r.status === 'active' ? 'ok' : r.status === 'voided' ? 'err' : 'line'}>
                {t(statusLabel[r.status])}
              </Pill>
            ),
          },
        ]}
      />
      <ActionError error={paged.error} />
    </Card>
  );
}
