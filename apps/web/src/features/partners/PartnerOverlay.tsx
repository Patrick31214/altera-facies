'use client';

import { Button, DataTable, EmptyState, Field, Icon, KpiTile, MoneyInput, Pill, Select, TextInput, useToast } from '@af/ui';
import { Plus } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { WithOverlay, useFmt } from '../founder/shared';
import { CopyField } from '../founder/CopyField';
import { ReasonModal } from '../founder/ReasonModal';
import { KIND_PATH, PartnerError, StatusPill, ruleChips, type CommissionRule, type PartnerDetail, type PartnerKind } from './shared';
import './partners.css';
import { LedgerTable, PayoutTable } from './PartnerOverlays';

/** A small in-overlay dialog (the adjustment); errors stay inside it. */
function RouteModalLike({ title, children, onCancel, onConfirm, valid }: { title: string; children: React.ReactNode; onCancel: () => void; onConfirm: () => Promise<void>; valid: boolean }) {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="pt-inline-dialog" role="group" aria-label={title}>
      <h4>{title}</h4>
      {children}
      <PartnerError error={error} />
      <div className="pt-actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button
          size="sm"
          loading={busy}
          disabled={!valid}
          onClick={() =>
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            })()
          }
        >
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}

export function PartnerOverlay({ mode, kind, data, rules }: { mode: 'intercepted' | 'page'; kind: PartnerKind; data: PartnerDetail; rules: readonly CommissionRule[] }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const manage = can('platform.partner.manage', { kind: 'platform' });
  const commission = can('platform.commission.manage', { kind: 'platform' });
  const payouts = can('platform.payout.approve', { kind: 'platform' });
  const [reason, setReason] = useState<'suspend' | 'activate' | 'delete' | null>(null);
  const [adjust, setAdjust] = useState<{ amount: number | null; reason: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => router.refresh();
  const act = async (fn: () => Promise<unknown>, message?: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (message) toast.success(message);
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const bal = data.balances.find((b) => b.currency === data.currency) ?? data.balances[0];
  const path = { params: { path: { partnerId: data.id } } };
  return (
    <RouteSheet
      mode={mode}
      parentHref={KIND_PATH[kind]}
      size="xl"
      eyebrow={kind === 'affiliate' ? t('partners.form.affiliate') : t('partners.form.partner')}
      title={data.displayName}
      description={[data.origin, data.email].filter(Boolean).join(' · ')}
      headerAside={<StatusPill status={data.status} deleted={data.deleted} />}
    >
      <div className="stack stack--lg">
        <div className="founder-kpis">
          <KpiTile label={t('partners.detail.pending')} value={fmt.money(bal?.pendingCents ?? 0, bal?.currency ?? data.currency)} />
          <KpiTile label={t('partners.detail.available')} value={fmt.money(bal?.availableCents ?? 0, bal?.currency ?? data.currency)} />
          <KpiTile label={t('partners.detail.earned')} value={fmt.money(bal?.earnedCents ?? 0, bal?.currency ?? data.currency)} />
          <KpiTile label={t('partners.detail.paidOut')} value={fmt.money(bal?.paidOutCents ?? 0, bal?.currency ?? data.currency)} />
        </div>

        <section className="founder-section" aria-labelledby="pt-account-h">
          <h3 id="pt-account-h" className="af-eyebrow">
            {t('partners.detail.account')}
          </h3>
          <dl className="pt-facts">
            <dt>{t('partners.detail.account')}</dt>
            <dd>{data.hasAccount ? t('partners.detail.accountActive') : data.invitationPending ? t('partners.detail.accountPending') : t('partners.detail.accountNone')}</dd>
            <dt>{t('partners.detail.payoutMethod')}</dt>
            <dd>
              {t(`partners.detail.method.${data.payoutMethod}` as MessageKey)}
              {data.pixKeyHint ? ` · ${data.pixKeyHint}` : ''}
            </dd>
            <dt>{t('partners.detail.taxId')}</dt>
            <dd>{data.taxIdHint ?? '—'}</dd>
            <dt>{t('partners.form.rule')}</dt>
            <dd>{data.rule ? ruleChips(t, fmt, data.rule).join(' → ') : t('partners.rule.none')}</dd>
            {data.dealLabel && (
              <>
                <dt>{t('partners.col.deal')}</dt>
                <dd>{data.dealLabel}</dd>
              </>
            )}
          </dl>
          {manage && !data.deleted && (
            <div className="pt-actions">
              <Field label={t('partners.form.rule')}>
                <Select
                  value={data.ruleIsOwn && data.rule ? data.rule.id : 'default'}
                  onValueChange={(v) => void act(() => call((api) => api.PATCH('/founder/partners/{partnerId}', { ...path, body: { commissionRuleId: v === 'default' ? null : v } })), t('common.saved'))}
                  options={[{ value: 'default', label: t('partners.form.ruleDefault') }, ...rules.map((r) => ({ value: r.id, label: r.name }))]}
                />
              </Field>
              {!data.hasAccount && (
                <Button variant="ghost" size="sm" loading={busy} onClick={() => void act(() => call((api) => api.POST('/founder/partners/{partnerId}/invite', { ...path, body: {} })), t('partners.detail.reinvited'))}>
                  {t('partners.detail.reinvite')}
                </Button>
              )}
              {data.status === 'suspended' ? (
                <Button variant="ghost" size="sm" onClick={() => setReason('activate')}>
                  {t('partners.detail.activate')}
                </Button>
              ) : (
                data.status === 'active' && (
                  <Button variant="ghost" size="sm" onClick={() => setReason('suspend')}>
                    {t('partners.detail.suspend')}
                  </Button>
                )
              )}
              <Button variant="ghost" size="sm" onClick={() => setReason('delete')}>
                {t('partners.detail.delete')}
              </Button>
            </div>
          )}
          {manage && data.deleted && (
            <Button size="sm" loading={busy} onClick={() => void act(() => call((api) => api.POST('/founder/partners/{partnerId}/restore', { ...path, body: {} })), t('common.saved'))}>
              {t('partners.detail.restore')}
            </Button>
          )}
        </section>

        <section className="founder-section" aria-labelledby="pt-links-h">
          <div className="pt-section-head">
            <h3 id="pt-links-h" className="af-eyebrow">
              {t('partners.detail.links')}
            </h3>
            {manage && !data.deleted && (
              <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Plus} />} loading={busy} onClick={() => void act(() => call((api) => api.POST('/founder/partners/{partnerId}/links', { ...path, body: { landingPath: '/' } })), t('common.saved'))}>
                {t('partners.detail.newLink')}
              </Button>
            )}
          </div>
          <ul className="pt-links">
            {data.links.map((l) => (
              <li key={l.id} className="pt-link">
                <CopyField label={`${l.code}${l.label ? ` · ${l.label}` : ''}`} value={l.url} />
                <div className="pt-link-meta">
                  <span className="muted small">{t('partners.detail.linkStats', { clicks: fmt.int(l.clicks), signups: fmt.int(l.signups), sales: fmt.int(l.conversions) })}</span>
                  {l.status === 'paused' && <Pill tone="line">{t('partners.detail.pause')}</Pill>}
                  {manage && (
                    <Button size="sm" variant="ghost" onClick={() => void act(() => call((api) => api.PATCH('/founder/partner-links/{linkId}', { params: { path: { linkId: l.id } }, body: { status: l.status === 'active' ? 'paused' : 'active' } })), t('common.saved'))}>
                      {l.status === 'active' ? t('partners.detail.pause') : t('partners.detail.resume')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="founder-section" aria-labelledby="pt-ref-h">
          <h3 id="pt-ref-h" className="af-eyebrow">
            {t('partners.detail.referrals')}
          </h3>
          <DataTable
            caption={t('partners.detail.referrals')}
            density="compact"
            rows={data.attributions}
            rowKey={(a) => a.id}
            empty={<EmptyState size="compact" title={t('partners.detail.noReferrals')} />}
            columns={[
              { key: 'org', header: t('partners.col.name'), cell: (a) => <strong>{a.organizationName}</strong> },
              { key: 'code', header: t('partners.form.code'), hideOnMobile: true, cell: (a) => a.code },
              { key: 'when', header: t('partners.payouts.col.requested'), hideOnMobile: true, cell: (a) => fmt.date(a.attributedAt) },
              {
                key: 'status',
                header: t('partners.col.status'),
                cell: (a) =>
                  a.status === 'rejected' ? (
                    <Pill tone="err">{t('partners.detail.rejected', { reason: t(`partners.reason.${a.rejectionReason ?? 'self_referral'}` as MessageKey) })}</Pill>
                  ) : (
                    <span className="small">{t('partners.detail.paidInvoices', { count: a.paidInvoices })}</span>
                  ),
              },
            ]}
          />
        </section>

        <section className="founder-section" aria-labelledby="pt-ledger-h">
          <div className="pt-section-head">
            <h3 id="pt-ledger-h" className="af-eyebrow">
              {t('partners.detail.ledger')}
            </h3>
            <div className="pt-actions">
              {commission && !data.deleted && (
                <Button size="sm" variant="ghost" onClick={() => setAdjust({ amount: null, reason: '' })}>
                  {t('partners.detail.adjust')}
                </Button>
              )}
              {payouts && (bal?.availableCents ?? 0) > 0 && data.status === 'active' && (
                <Button size="sm" loading={busy} onClick={() => void act(() => call((api) => api.POST('/founder/partners/{partnerId}/payouts', { ...path, body: { currency: bal!.currency } })), t('common.saved'))}>
                  {t('partners.detail.preparePayout')}
                </Button>
              )}
            </div>
          </div>
          <LedgerTable rows={data.recentEntries} />
        </section>

        <section className="founder-section" aria-labelledby="pt-payouts-h">
          <h3 id="pt-payouts-h" className="af-eyebrow">
            {t('partners.detail.payouts')}
          </h3>
          <PayoutTable rows={data.payouts} hrefOf={(p) => `${KIND_PATH.affiliate}/repasses/${p.id}`} />
        </section>
        <PartnerError error={error} />
      </div>

      <WithOverlay>
        {(overlay) => (
          <>
            <ReasonModal
              open={reason !== null}
              onOpenChange={(o) => !o && setReason(null)}
              danger={reason !== 'activate'}
              title={reason === 'delete' ? t('partners.detail.delete') : reason === 'suspend' ? t('partners.detail.suspend') : t('partners.detail.activate')}
              description={reason === 'delete' ? t('partners.detail.deleteReason') : reason === 'suspend' ? t('partners.detail.suspendReason') : t('partners.detail.activateReason')}
              confirmLabel={reason === 'delete' ? t('partners.detail.delete') : reason === 'suspend' ? t('partners.detail.suspend') : t('partners.detail.activate')}
              onConfirm={async (r) => {
                if (reason === 'delete') {
                  await call((api) => api.POST('/founder/partners/{partnerId}/delete', { ...path, body: { reason: r } }));
                  overlay.closeAfterSave();
                } else {
                  await call((api) => api.POST('/founder/partners/{partnerId}/status', { ...path, body: { status: reason === 'suspend' ? 'suspended' : 'active', reason: r } }));
                  toast.success(t('common.saved'));
                  refresh();
                }
              }}
            />
            {adjust && (
              <RouteModalLike
                title={t('partners.detail.adjust')}
                onCancel={() => setAdjust(null)}
                onConfirm={async () => {
                  await call((api) => api.POST('/founder/partners/{partnerId}/adjustments', { ...path, body: { amountCents: adjust.amount ?? 0, currency: data.currency, reason: adjust.reason.trim() } }));
                  setAdjust(null);
                  toast.success(t('common.saved'));
                  refresh();
                }}
                valid={!!adjust.amount && adjust.reason.trim().length >= 3}
              >
                <Field label={t('partners.detail.adjustAmount')}>
                  <MoneyInput currency={data.currency} allowNegative value={adjust.amount} onValueChange={(v) => setAdjust((s) => (s ? { ...s, amount: v } : s))} />
                </Field>
                <Field label={t('partners.detail.adjustReason')}>
                  <TextInput value={adjust.reason} maxLength={500} onChange={(e) => setAdjust((s) => (s ? { ...s, reason: e.target.value } : s))} />
                </Field>
              </RouteModalLike>
            )}
          </>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
