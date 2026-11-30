'use client';

import { unwrap } from '@af/sdk';
import { Button, Checkbox, DataTable, EmptyState, Field, Icon, IconButton, KpiTile, MoneyInput, NumberInput, Pill, SegmentedControl, Select, TextInput, Textarea, useToast } from '@af/ui';
import { Plus, Trash } from '@phosphor-icons/react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteModal, RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { CopyField, ReasonModal, WithOverlay, fieldError, useFmt, usePaged } from '../founder/shared';
import {
  KIND_PATH,
  PartnerError,
  PayoutPill,
  StatusPill,
  ruleChips,
  type CommissionRule,
  type LedgerEntry,
  type PartnerDetail,
  type PartnerKind,
  type Payout,
  type PayoutDetail,
  type PayoutPage,
  type Program,
} from './shared';
import './partners.css';

// ── New affiliate / partner ───────────────────────────────────────────────────────
export function NewPartnerOverlay({ mode, kind, rules }: { mode: 'intercepted' | 'page'; kind: PartnerKind; rules: readonly CommissionRule[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const [f, setF] = useState({ displayName: '', email: '', origin: '', ruleId: '', dealLabel: '', dealTerms: '', notes: '', code: '', landingPath: '/', invite: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'partner-new';
  const valid = f.displayName.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim());
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  return (
    <RouteSheet
      mode={mode}
      parentHref={KIND_PATH[kind]}
      size="lg"
      eyebrow={t('partners.title')}
      title={kind === 'affiliate' ? t('partners.new.affiliate') : t('partners.new.partner')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                {t('partners.form.create')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/partners', {
                      body: {
                        kind,
                        displayName: f.displayName.trim(),
                        email: f.email.trim(),
                        ...(f.origin.trim() ? { origin: f.origin.trim() } : {}),
                        ...(f.ruleId ? { commissionRuleId: f.ruleId } : {}),
                        ...(f.dealLabel.trim() ? { dealLabel: f.dealLabel.trim() } : {}),
                        ...(f.dealTerms.trim() ? { dealTerms: f.dealTerms.trim() } : {}),
                        ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
                        link: { ...(f.code.trim() ? { code: f.code.trim().toUpperCase() } : {}), landingPath: f.landingPath || '/' },
                        invite: f.invite,
                      },
                    }),
                  );
                  overlay.closeAfterSave(f.invite ? t('partners.created') : t('partners.createdNoInvite'));
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="founder-fields founder-fields--wide">
              <Field label={t('partners.form.name')} required error={fieldError(t, error, 'displayName')}>
                <TextInput value={f.displayName} maxLength={200} onChange={(e) => set('displayName', e.target.value)} />
              </Field>
              <Field label={t('partners.form.email')} required error={fieldError(t, error, 'email')}>
                <TextInput type="email" value={f.email} maxLength={254} autoComplete="off" onChange={(e) => set('email', e.target.value)} />
              </Field>
              <Field label={t('partners.form.origin')} hint={t('partners.form.originHint')} optional>
                <TextInput value={f.origin} maxLength={120} onChange={(e) => set('origin', e.target.value)} />
              </Field>
              <Field label={t('partners.form.rule')} optional>
                <Select value={f.ruleId || 'default'} onValueChange={(v) => set('ruleId', v === 'default' ? '' : v)} options={[{ value: 'default', label: t('partners.form.ruleDefault') }, ...rules.map((r) => ({ value: r.id, label: r.name }))]} />
              </Field>
              <Field label={t('partners.form.code')} hint={t('partners.form.codeHint')} optional error={fieldError(t, error, 'link.code')}>
                <TextInput value={f.code} maxLength={40} autoCapitalize="characters" onChange={(e) => set('code', e.target.value.toUpperCase())} />
              </Field>
              <Field label={t('partners.form.landing')} optional error={fieldError(t, error, 'link.landingPath')}>
                <TextInput value={f.landingPath} maxLength={200} onChange={(e) => set('landingPath', e.target.value)} />
              </Field>
            </div>
            {kind === 'partner' && (
              <div className="founder-fields founder-fields--wide">
                <Field label={t('partners.form.dealLabel')} hint={t('partners.form.dealLabelHint')} optional>
                  <TextInput value={f.dealLabel} maxLength={120} onChange={(e) => set('dealLabel', e.target.value)} />
                </Field>
                <Field label={t('partners.form.dealTerms')} optional>
                  <Textarea value={f.dealTerms} maxLength={2000} onChange={(e) => set('dealTerms', e.target.value)} />
                </Field>
              </div>
            )}
            <Field label={t('partners.form.notes')} optional>
              <Textarea value={f.notes} maxLength={2000} onChange={(e) => set('notes', e.target.value)} />
            </Field>
            <Checkbox checked={f.invite} onCheckedChange={(v) => set('invite', v)} label={t('partners.form.invite')} />
            <PartnerError error={error} />
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}

// ── One affiliate / partner ───────────────────────────────────────────────────────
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

export function LedgerTable({ rows, nextCursor, onLoadMore, loadingMore }: { rows: readonly LedgerEntry[]; nextCursor?: string | null; onLoadMore?: () => void; loadingMore?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <DataTable
      caption={t('partners.detail.ledger')}
      density="compact"
      rows={rows}
      rowKey={(e) => e.id}
      nextCursor={nextCursor}
      onLoadMore={onLoadMore ? () => onLoadMore() : undefined}
      loadingMore={loadingMore}
      empty={<EmptyState size="compact" title={t('partners.empty')} />}
      columns={[
        { key: 'when', header: t('partners.payouts.col.requested'), cell: (e) => fmt.date(e.createdAt) },
        {
          key: 'kind',
          header: t('partners.rules.kind'),
          cell: (e) => (
            <span className="founder-cell-stack">
              <strong>{t(`partners.entry.${e.kind}` as MessageKey)}</strong>
              <span className="muted small">{[e.organizationName, e.rateBp !== null ? fmt.pct(e.rateBp, 2) : null, e.reason].filter(Boolean).join(' · ')}</span>
            </span>
          ),
        },
        { key: 'available', header: t('partners.detail.available'), hideOnMobile: true, cell: (e) => (e.available ? '✓' : t('partners.entry.availableOn', { date: fmt.date(e.availableAt) })) },
        { key: 'amount', header: t('partners.payouts.col.amount'), numeric: true, cell: (e) => <strong className={e.amountCents < 0 ? 'pt-negative' : undefined}>{fmt.money(e.amountCents, e.currency)}</strong> },
      ]}
    />
  );
}

export function PayoutTable({ rows, hrefOf, nextCursor, onLoadMore, loadingMore, showPartner }: { rows: readonly Payout[]; hrefOf?: (p: Payout) => string; nextCursor?: string | null; onLoadMore?: () => void; loadingMore?: boolean; showPartner?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <DataTable
      caption={t('partners.payouts.title')}
      density="compact"
      rows={rows}
      rowKey={(p) => p.id}
      getRowHref={hrefOf}
      nextCursor={nextCursor}
      onLoadMore={onLoadMore ? () => onLoadMore() : undefined}
      loadingMore={loadingMore}
      empty={<EmptyState size="compact" title={t('partners.detail.noPayouts')} />}
      columns={[
        ...(showPartner ? [{ key: 'partner', header: t('partners.payouts.col.partner'), cell: (p: Payout) => <strong>{p.partnerName ?? '—'}</strong> }] : []),
        { key: 'when', header: t('partners.payouts.col.requested'), cell: (p) => fmt.date(p.requestedAt) },
        { key: 'dest', header: t('partners.payouts.col.destination'), hideOnMobile: true, cell: (p) => p.destinationHint ?? p.provider },
        { key: 'status', header: t('partners.col.status'), cell: (p) => <PayoutPill status={p.status} /> },
        { key: 'amount', header: t('partners.payouts.col.amount'), numeric: true, cell: (p) => <strong>{fmt.money(p.amountCents, p.currency)}</strong> },
      ]}
    />
  );
}

// ── Commission rules and the program ──────────────────────────────────────────────
type RuleDraft = { id: string | null; name: string; kind: 'percent' | 'fixed'; rate: number | null; amount: number | null; currency: string; duration: 'one_off' | 'recurring'; months: number | null; appliesTo: 'affiliate' | 'partner' | 'any'; isDefault: boolean; tiers: { minSales: number | null; value: number | null }[] };

const draftOf = (r: CommissionRule | null): RuleDraft =>
  r
    ? {
        id: r.id,
        name: r.name,
        kind: r.kind,
        rate: r.percentBp !== null ? r.percentBp / 100 : null,
        amount: r.amountCents,
        currency: r.currency ?? 'BRL',
        duration: r.duration,
        months: r.recurringMonths,
        appliesTo: r.appliesTo,
        isDefault: r.isDefault,
        tiers: r.tiers.map((x) => ({ minSales: x.minSales, value: r.kind === 'percent' ? (x.percentBp ?? 0) / 100 : (x.amountCents ?? null) })),
      }
    : { id: null, name: '', kind: 'percent', rate: 20, amount: null, currency: 'BRL', duration: 'recurring', months: 12, appliesTo: 'any', isDefault: false, tiers: [] };

export function RulesOverlay({ mode, kind, rules, program }: { mode: 'intercepted' | 'page'; kind: PartnerKind; rules: readonly CommissionRule[]; program: Program }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const manage = can('platform.commission.manage', { kind: 'platform' });
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [prog, setProg] = useState<{ model: Program['attributionModel']; window: number | null; hold: number | null; min: number | null }>({ model: program.attributionModel, window: program.attributionWindowDays, hold: program.holdDays, min: (program.minPayoutCents.BRL ?? program.defaultMinPayoutCents) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const ruleValid = !!draft && draft.name.trim().length > 0 && (draft.kind === 'percent' ? (draft.rate ?? 0) > 0 : (draft.amount ?? 0) > 0) && draft.tiers.every((x) => (x.minSales ?? 0) >= 1 && (x.value ?? 0) > 0);
  return (
    <RouteSheet mode={mode} parentHref={KIND_PATH[kind]} size="lg" eyebrow={t('partners.title')} title={t('partners.rules.title')} description={t('partners.rules.body')}>
      <WithOverlay>
        {(overlay) => {
          const run = async (fn: () => Promise<unknown>) => {
            setBusy(true);
            setError(null);
            try {
              await fn();
              overlay.closeAfterSave();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          };
          return (
            <div className="stack stack--lg">
              <ul className="pt-rules">
                {rules.map((r) => (
                  <li key={r.id} className="pt-rule-row">
                    <div className="founder-cell-stack">
                      <strong>
                        {r.name} {r.isDefault && <Pill tone="ok">{t('partners.rules.default')}</Pill>}
                      </strong>
                      <span className="small">{ruleChips(t, fmt, r).join(' → ')}</span>
                      <span className="muted small">{t('partners.rules.partnersUsing', { count: r.partners })}</span>
                    </div>
                    {manage && (
                      <div className="pt-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDraft(draftOf(r))}>
                          {t('partners.rules.edit')}
                        </Button>
                        <Button size="sm" variant="ghost" loading={busy} onClick={() => void run(() => call((api) => api.POST('/founder/commission-rules/{ruleId}/archive', { params: { path: { ruleId: r.id } }, body: { archived: true } })))}>
                          {t('partners.rules.archive')}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {manage && !draft && (
                <div>
                  <Button leadingIcon={<Icon icon={Plus} />} variant="ghost" onClick={() => setDraft(draftOf(null))}>
                    {t('partners.rules.new')}
                  </Button>
                </div>
              )}
              {manage && draft && (
                <form
                  className="stack pt-rule-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!ruleValid) return;
                    const body = {
                      name: draft.name.trim(),
                      kind: draft.kind,
                      percentBp: draft.kind === 'percent' ? Math.round((draft.rate ?? 0) * 100) : null,
                      amountCents: draft.kind === 'fixed' ? draft.amount : null,
                      currency: draft.kind === 'fixed' ? draft.currency : null,
                      duration: draft.duration,
                      recurringMonths: draft.duration === 'recurring' ? draft.months : null,
                      tiers: draft.tiers.map((x) => (draft.kind === 'percent' ? { minSales: x.minSales ?? 1, percentBp: Math.round((x.value ?? 0) * 100) } : { minSales: x.minSales ?? 1, amountCents: x.value ?? 1 })),
                      appliesTo: draft.appliesTo,
                      isDefault: draft.isDefault,
                    };
                    void run(() => (draft.id ? call((api) => api.PATCH('/founder/commission-rules/{ruleId}', { params: { path: { ruleId: draft.id! } }, body })) : call((api) => api.POST('/founder/commission-rules', { body }))));
                  }}
                >
                  <div className="founder-fields founder-fields--wide">
                    <Field label={t('partners.rules.name')} required>
                      <TextInput value={draft.name} maxLength={120} onChange={(e) => set('name', e.target.value)} />
                    </Field>
                    <Field label={t('partners.rules.kind')}>
                      <SegmentedControl aria-label={t('partners.rules.kind')} value={draft.kind} onValueChange={(v) => set('kind', v)} options={[{ value: 'percent', label: t('partners.rules.percent') }, { value: 'fixed', label: t('partners.rules.fixed') }]} />
                    </Field>
                    {draft.kind === 'percent' ? (
                      <Field label={t('partners.rules.rate')} required error={fieldError(t, error, 'percentBp')}>
                        <NumberInput value={draft.rate} min={0.01} max={100} decimals={2} onValueChange={(v) => set('rate', v)} />
                      </Field>
                    ) : (
                      <Field label={t('partners.rules.amount')} required error={fieldError(t, error, 'amountCents')}>
                        <MoneyInput currency={draft.currency} value={draft.amount} onValueChange={(v) => set('amount', v)} />
                      </Field>
                    )}
                    <Field label={t('partners.rules.duration')}>
                      <SegmentedControl aria-label={t('partners.rules.duration')} value={draft.duration} onValueChange={(v) => set('duration', v)} options={[{ value: 'recurring', label: t('partners.rules.recurring') }, { value: 'one_off', label: t('partners.rules.oneOff') }]} />
                    </Field>
                    {draft.duration === 'recurring' && (
                      <Field label={t('partners.rules.months')} optional>
                        <NumberInput value={draft.months} min={1} max={120} onValueChange={(v) => set('months', v)} />
                      </Field>
                    )}
                    <Field label={t('partners.rules.appliesTo')}>
                      <Select value={draft.appliesTo} onValueChange={(v) => set('appliesTo', v)} options={[{ value: 'any', label: t('partners.rules.any') }, { value: 'affiliate', label: t('partners.form.affiliate') }, { value: 'partner', label: t('partners.form.partner') }]} />
                    </Field>
                  </div>
                  <fieldset className="pt-tiers">
                    <legend className="af-eyebrow">{t('partners.rules.tiers')}</legend>
                    {draft.tiers.map((tier, i) => (
                      <div key={i} className="pt-tier">
                        <Field label={t('partners.rules.tierSales')}>
                          <NumberInput value={tier.minSales} min={1} max={1_000_000} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, minSales: v } : x)))} />
                        </Field>
                        {draft.kind === 'percent' ? (
                          <Field label={t('partners.rules.rate')}>
                            <NumberInput value={tier.value} min={0.01} max={100} decimals={2} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
                          </Field>
                        ) : (
                          <Field label={t('partners.rules.amount')}>
                            <MoneyInput currency={draft.currency} value={tier.value} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
                          </Field>
                        )}
                        <IconButton icon={<Icon icon={Trash} />} aria-label={t('partners.rules.removeTier', { n: i + 1 })} onClick={() => set('tiers', draft.tiers.filter((_, j) => j !== i))} />
                      </div>
                    ))}
                    {fieldError(t, error, 'tiers') && <p className="af-error-text">{fieldError(t, error, 'tiers')}</p>}
                    <div>
                      <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Plus} />} disabled={draft.tiers.length >= 10} onClick={() => set('tiers', [...draft.tiers, { minSales: null, value: null }])}>
                        {t('partners.rules.addTier')}
                      </Button>
                    </div>
                  </fieldset>
                  <Checkbox checked={draft.isDefault} onCheckedChange={(v) => set('isDefault', v)} label={t('partners.rules.makeDefault')} />
                  <div className="pt-actions">
                    <Button variant="ghost" onClick={() => setDraft(null)}>
                      {t('common.cancel')}
                    </Button>
                    <Button type="submit" loading={busy} disabled={!ruleValid}>
                      {t('partners.rules.save')}
                    </Button>
                  </div>
                </form>
              )}

              <section className="founder-section" aria-labelledby="pt-program-h">
                <h3 id="pt-program-h" className="af-eyebrow">
                  {t('partners.program.title')}
                </h3>
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(() =>
                      call((api) =>
                        api.PUT('/founder/partners/program', {
                          body: { attributionModel: prog.model, attributionWindowDays: prog.window ?? 90, holdDays: prog.hold ?? 30, minPayoutCents: { ...program.minPayoutCents, BRL: prog.min ?? 0 } },
                        }),
                      ),
                    );
                  }}
                >
                  <div className="founder-fields founder-fields--wide">
                    <Field label={t('partners.program.model')}>
                      <SegmentedControl
                        aria-label={t('partners.program.model')}
                        disabled={!manage}
                        value={prog.model}
                        onValueChange={(v) => setProg((s) => ({ ...s, model: v }))}
                        options={[{ value: 'first_touch', label: t('partners.program.firstTouch') }, { value: 'last_touch', label: t('partners.program.lastTouch') }]}
                      />
                    </Field>
                    <Field label={t('partners.program.window')}>
                      <NumberInput value={prog.window} min={1} max={730} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, window: v }))} />
                    </Field>
                    <Field label={t('partners.program.hold')}>
                      <NumberInput value={prog.hold} min={0} max={180} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, hold: v }))} />
                    </Field>
                    <Field label={t('partners.program.min')}>
                      <MoneyInput value={prog.min} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, min: v }))} />
                    </Field>
                  </div>
                  {manage && (
                    <div className="pt-actions">
                      <Button type="submit" loading={busy}>
                        {t('partners.program.save')}
                      </Button>
                    </div>
                  )}
                </form>
              </section>
              <PartnerError error={error} />
            </div>
          );
        }}
      </WithOverlay>
    </RouteSheet>
  );
}

// ── Payouts (approval queue and one payout) ───────────────────────────────────────
export function PayoutsOverlay({ mode, first, status }: { mode: 'intercepted' | 'page'; first: PayoutPage; status: string | null }) {
  const { t } = useApp();
  const { api } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/founder/payouts', { params: { query: { cursor, limit: 50, ...(status ? { status: status as Payout['status'] } : {}) } } })));
  return (
    <RouteSheet mode={mode} parentHref={KIND_PATH.affiliate} size="lg" eyebrow={t('partners.title')} title={t('partners.payouts.title')}>
      <div className="stack">
        <Field label={t('partners.payouts.filter')}>
          <Select
            value={status ?? 'all'}
            onValueChange={(v) => {
              const next = new URLSearchParams(params.toString());
              if (v === 'all') next.delete('status');
              else next.set('status', v);
              router.replace(`${pathname}${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false });
            }}
            options={[{ value: 'all', label: t('partners.payouts.all') }, ...(['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled'] as const).map((s) => ({ value: s, label: t(`partners.payouts.status.${s}`) }))]}
          />
        </Field>
        <PayoutTable rows={paged.rows} showPartner hrefOf={(p) => `${KIND_PATH.affiliate}/repasses/${p.id}`} nextCursor={paged.nextCursor} onLoadMore={() => void paged.loadMore()} loadingMore={paged.loadingMore} />
      </div>
    </RouteSheet>
  );
}

export function PayoutOverlay({ mode, data }: { mode: 'intercepted' | 'page'; data: PayoutDetail }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const approve = can('platform.payout.approve', { kind: 'platform' });
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const bal = data.balances.find((b) => b.currency === data.currency);
  return (
    <RouteModal
      mode={mode}
      parentHref={`${KIND_PATH.affiliate}/repasses`}
      size="lg"
      eyebrow={t('partners.payouts.title')}
      title={`${data.partnerName ?? '—'} · ${fmt.money(data.amountCents, data.currency)}`}
      headerAside={<PayoutPill status={data.status} />}
      footer={
        <WithOverlay>
          {(overlay) =>
            approve && data.status === 'pending_approval' ? (
              <>
                <Button variant="ghost" onClick={() => setRejecting(true)}>
                  {t('partners.payouts.reject')}
                </Button>
                <Button
                  loading={busy}
                  onClick={() =>
                    void (async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        await call((api) => api.POST('/founder/payouts/{payoutId}/approve', { params: { path: { payoutId: data.id } }, body: {} }));
                        overlay.closeAfterSave(t('partners.payouts.approved'));
                      } catch (e) {
                        setError(e);
                      } finally {
                        setBusy(false);
                      }
                    })()
                  }
                >
                  {t('partners.payouts.approve')}
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.close')}
              </Button>
            )
          }
        </WithOverlay>
      }
    >
      <div className="stack">
        <dl className="pt-facts">
          <dt>{t('partners.payouts.col.destination')}</dt>
          <dd>{data.destinationHint ?? data.provider}</dd>
          <dt>{t('partners.payouts.col.requested')}</dt>
          <dd>{fmt.dateTime(data.requestedAt)}</dd>
          {data.failureReason && (
            <>
              <dt>{t('partners.col.status')}</dt>
              <dd>{t('partners.payouts.failure', { reason: data.failureReason })}</dd>
            </>
          )}
          <dt>{t('partners.payouts.balanceAfter')}</dt>
          <dd>{bal ? `${t('partners.detail.available')}: ${fmt.money(bal.availableCents, bal.currency)} · ${t('partners.detail.pending')}: ${fmt.money(bal.pendingCents, bal.currency)}` : '—'}</dd>
        </dl>
        <LedgerTable rows={data.recentEntries} />
        <PartnerError error={error} />
      </div>
      <WithOverlay>
        {(overlay) => (
          <ReasonModal
            open={rejecting}
            onOpenChange={setRejecting}
            danger
            title={t('partners.payouts.reject')}
            description={t('partners.payouts.rejectReason')}
            confirmLabel={t('partners.payouts.reject')}
            onConfirm={async (reason) => {
              await call((api) => api.POST('/founder/payouts/{payoutId}/reject', { params: { path: { payoutId: data.id } }, body: { reason } }));
              overlay.closeAfterSave();
            }}
          />
        )}
      </WithOverlay>
    </RouteModal>
  );
}
