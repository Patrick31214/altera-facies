'use client';

import { Button, Card, DataTable, EmptyState, Field, KpiTile, Pill, PillTabs, PillTabsPanel, SegmentedControl, TextInput, TopBar, Toggle, useToast } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { INVOICE_STATUS } from '../../billing/status';
import type { DunningRule, DunningRules, FounderInvoice, FounderInvoicePage, InvoiceDetail, PaymentEventPage, PaymentsOverview } from '../../billing/types';
import { InvoiceOverlay } from '../../billing/BillingOverlays';
import { ActionError, WithOverlay, useFmt, usePaged } from '../shared';
import { ReasonModal } from '../ReasonModal';
import '../founder.css';
import '../../billing/billing.css';

export type BillingTab = 'faturas' | 'regras' | 'pagamentos';

/** /founder/cobranca — invoices of every clinic, dunning rules, and the payments layer's health. */
export function FounderBillingView({ tab, invoices, dunning, payments, events, overdueOnly }: { tab: BillingTab; invoices: FounderInvoicePage; dunning: DunningRules; payments: PaymentsOverview | null; events: PaymentEventPage | null; overdueOnly: boolean }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const { call } = useApi();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const setParam = (k: string, v: string | null) => {
    const sp = new URLSearchParams(search.toString());
    if (v) sp.set(k, v);
    else sp.delete(k);
    router.replace(`${pathname}${sp.toString() ? `?${sp.toString()}` : ''}`, { scroll: false });
  };
  const paged = usePaged<FounderInvoice>(invoices, (cursor) => call((api) => api.GET('/founder/invoices', { params: { query: { cursor, limit: 50, ...(overdueOnly ? { overdue: true } : {}) } } })));
  const evPaged = usePaged(events ?? { items: [], nextCursor: null }, (cursor) => call((api) => api.GET('/founder/payments/events', { params: { query: { cursor, limit: 50 } } })));
  const manage = can('platform.dunning.manage', { kind: 'platform' });

  return (
    <div className="page">
      <TopBar title={t('fbilling.title')} subtitle={t('fbilling.subtitle')} actions={<FounderTopActions />} />
      <div className="founder-kpis">
        <KpiTile label={t('fbilling.kpi.pastDue')} value={fmt.int(dunning.pastDue)} captionTone={dunning.pastDue ? 'warn' : 'muted'} />
        <KpiTile label={t('fbilling.kpi.suspended')} value={fmt.int(dunning.suspended)} captionTone={dunning.suspended ? 'danger' : 'muted'} />
        <KpiTile label={t('fbilling.kpi.overdue')} value={dunning.openOverdue.length ? dunning.openOverdue.map((o) => fmt.money(o.totalCents, o.currency)).join(' · ') : fmt.money(0)} caption={t('fbilling.kpi.overdueInvoices', { n: dunning.openOverdue.reduce((n, o) => n + o.invoices, 0) })} />
        <KpiTile label={t('fbilling.kpi.disputes')} value={fmt.int(payments?.openDisputes ?? 0)} caption={t('fbilling.kpi.failedEvents', { n: payments?.failedEvents ?? 0 })} />
      </div>
      <PillTabs
        aria-label={t('fbilling.title')}
        value={tab}
        onValueChange={(v) => setParam('aba', v === 'faturas' ? null : v)}
        items={[
          { value: 'faturas', label: t('fbilling.tab.invoices') },
          { value: 'regras', label: t('fbilling.tab.rules') },
          { value: 'pagamentos', label: t('fbilling.tab.payments') },
        ]}
      >
        <PillTabsPanel value="faturas">
          <Card>
            <SegmentedControl aria-label={t('fbilling.filter')} value={overdueOnly ? 'overdue' : 'all'} onValueChange={(v) => setParam('atraso', v === 'overdue' ? '1' : null)} options={[{ value: 'all', label: t('fbilling.all') }, { value: 'overdue', label: t('fbilling.overdue') }]} />
            {paged.rows.length === 0 ? (
              <EmptyState description={t('fbilling.noInvoices')} />
            ) : (
              <DataTable<FounderInvoice>
                caption={t('fbilling.tab.invoices')}
                rows={paged.rows}
                rowKey={(i) => i.id}
                nextCursor={paged.nextCursor}
                loadingMore={paged.loadingMore}
                onLoadMore={() => void paged.loadMore()}
                columns={[
                  { key: 'n', header: t('billing.col.number'), cell: (i) => <Link href={`/founder/cobranca/faturas/${i.id}`} scroll={false}>{i.number}</Link> },
                  { key: 'o', header: t('fbilling.col.clinic'), cell: (i) => <Link href={`/founder/clinicas/${i.organizationId}`}>{i.organizationName}</Link> },
                  { key: 'c', header: t('countries.col.country'), hideOnMobile: true, cell: (i) => i.countryCode },
                  { key: 't', header: t('billing.col.total'), numeric: true, cell: (i) => fmt.money(i.totalCents, i.currency) },
                  { key: 'd', header: t('fbilling.col.due'), hideOnMobile: true, cell: (i) => fmt.date(i.dueAt) },
                  { key: 's', header: t('billing.col.status'), cell: (i) => <Pill tone={INVOICE_STATUS[i.status]?.tone ?? 'line'}>{t(INVOICE_STATUS[i.status]?.label ?? 'billing.invoice.open')}</Pill> },
                ]}
              />
            )}
          </Card>
        </PillTabsPanel>
        <PillTabsPanel value="regras">
          <Card eyebrow={t('fbilling.rules')} actions={manage ? <Button size="sm" href="/founder/cobranca/regras/novo">{t('fbilling.countryRule')}</Button> : undefined}>
            <p className="muted small">{t('fbilling.rulesBody')}</p>
            <DataTable<DunningRule>
              caption={t('fbilling.rules')}
              rows={[dunning.default, ...dunning.countries]}
              rowKey={(r) => r.countryCode ?? 'default'}
              columns={[
                { key: 'c', header: t('countries.col.country'), cell: (r) => <Link href={`/founder/cobranca/regras/${r.countryCode ?? 'padrao'}`} scroll={false}>{r.countryCode ?? t('fbilling.default')}</Link> },
                { key: 'r', header: t('fbilling.retries'), cell: (r) => (r.retryDays.length ? r.retryDays.map((d) => `+${d}d`).join(' · ') : '—') },
                { key: 'g', header: t('fbilling.grace'), numeric: true, cell: (r) => t('fbilling.days', { n: r.graceDays }) },
                { key: 'x', header: t('fbilling.cancelAfter'), numeric: true, cell: (r) => t('fbilling.days', { n: r.cancelAfterDays }) },
                { key: 'a', header: t('fbilling.reactivate'), cell: (r) => (r.reactivateOnPayment ? t('fbilling.yes') : t('fbilling.no')) },
              ]}
            />
          </Card>
        </PillTabsPanel>
        <PillTabsPanel value="pagamentos">
          {payments ? (
            <div className="stack stack--lg">
              <Card
                eyebrow={t('fbilling.providers')}
                actions={
                  can('platform.payment.manage', { kind: 'platform' }) ? (
                    <Button size="sm" variant="ghost" onClick={() => void call((api) => api.POST('/founder/payments/reconcile', { body: {} })).then(() => toast.success(t('fbilling.reconcileStarted')), setError)}>
                      {t('fbilling.reconcile')}
                    </Button>
                  ) : undefined
                }
              >
                <ul className="billing-open">
                  {payments.providers.map((p) => (
                    <li key={p.id}>
                      <span>
                        <strong>{p.name}</strong> <span className="muted small">{t('fbilling.countriesN', { n: p.countries.length })}</span>
                      </span>
                      <Pill tone={p.configured ? 'ok' : 'line'}>{p.configured ? t('fbilling.connected') : t('fbilling.notConnected')}</Pill>
                    </li>
                  ))}
                </ul>
                <p className="small">
                  {t('fbilling.accounts', { active: payments.accounts.active, onboarding: payments.accounts.onboarding, restricted: payments.accounts.restricted })}
                </p>
                {payments.volume30d.map((v) => (
                  <p key={v.currency} className="small">
                    {t('fbilling.volume', { paid: fmt.money(v.paidCents, v.currency), refunded: fmt.money(v.refundedCents, v.currency), n: v.charges })}
                  </p>
                ))}
                {payments.lastReconciliation && (
                  <p className="muted small">
                    {t('fbilling.lastRun', { date: fmt.dateTime(payments.lastReconciliation.startedAt), checked: payments.lastReconciliation.checked, corrected: payments.lastReconciliation.corrected })}
                  </p>
                )}
                <ActionError error={error} />
              </Card>
              <Card eyebrow={t('fbilling.events')}>
                {evPaged.rows.length === 0 ? (
                  <EmptyState description={t('fbilling.noEvents')} />
                ) : (
                  <DataTable
                    caption={t('fbilling.events')}
                    density="compact"
                    rows={evPaged.rows}
                    rowKey={(e) => e.id}
                    nextCursor={evPaged.nextCursor}
                    loadingMore={evPaged.loadingMore}
                    onLoadMore={() => void evPaged.loadMore()}
                    columns={[
                      { key: 'w', header: t('fbilling.col.received'), cell: (e) => fmt.dateTime(e.receivedAt) },
                      { key: 'p', header: t('fbilling.col.provider'), cell: (e) => e.provider },
                      { key: 't', header: t('fbilling.col.type'), cell: (e) => e.eventType },
                      { key: 's', header: t('billing.col.status'), cell: (e) => <Pill tone={e.status === 'failed' ? 'err' : e.status === 'processed' ? 'ok' : 'line'}>{e.status}</Pill> },
                      {
                        key: 'r',
                        header: '',
                        cell: (e) =>
                          e.status === 'failed' && can('platform.payment.manage', { kind: 'platform' }) ? (
                            <Button size="sm" variant="ghost" onClick={() => void call((api) => api.POST('/founder/payments/events/{eventId}/replay', { params: { path: { eventId: e.id } }, body: {} })).then(() => router.refresh(), setError)}>
                              {t('fbilling.replay')}
                            </Button>
                          ) : null,
                      },
                    ]}
                  />
                )}
              </Card>
            </div>
          ) : (
            <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
          )}
        </PillTabsPanel>
      </PillTabs>
    </div>
  );
}

/** /founder/cobranca/regras/[country] — the dunning rule of the default or of one country. */
export function DunningOverlay({ mode, rule, isNew }: { mode: 'intercepted' | 'page'; rule: DunningRule; isNew: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const manage = can('platform.dunning.manage', { kind: 'platform' });
  const [country, setCountry] = useState(rule.countryCode ?? '');
  const [retry, setRetry] = useState(rule.retryDays.join(', '));
  const [remind, setRemind] = useState(rule.reminderDaysBefore.join(', '));
  const [grace, setGrace] = useState(String(rule.graceDays));
  const [cancelAfter, setCancelAfter] = useState(String(rule.cancelAfterDays));
  const [reactivate, setReactivate] = useState(rule.reactivateOnPayment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const nums = (s: string) => s.split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  const isDefault = !isNew && rule.countryCode === null;
  // A country's own rule can go back to the default (soft-deleted, with a reason).
  const removable = !isNew && rule.countryCode !== null;
  const [removing, setRemoving] = useState(false);
  const save = async (overlay: { closeAfterSave: () => void }) => {
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/founder/billing/dunning', {
          body: { countryCode: isDefault ? null : country.trim().toUpperCase(), retryDays: nums(retry), reminderDaysBefore: nums(remind), graceDays: Number(grace), cancelAfterDays: Number(cancelAfter), reactivateOnPayment: reactivate, incompleteExpiryHours: rule.incompleteExpiryHours },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/cobranca?aba=regras"
      size="md"
      eyebrow={t('fbilling.rules')}
      title={isDefault ? t('fbilling.default') : isNew ? t('fbilling.countryRule') : (rule.countryCode ?? '')}
      description={t('fbilling.rulesBody')}
      footer={
        manage ? (
          <WithOverlay>
            {(overlay) => (
              <>
                {removable && (
                  <>
                    <Button variant="ghost" onClick={() => setRemoving(true)}>
                      {t('fbilling.removeRule')}
                    </Button>
                    <ReasonModal
                      open={removing}
                      onOpenChange={setRemoving}
                      danger
                      title={t('fbilling.removeRuleTitle', { country: rule.countryCode ?? '' })}
                      description={t('fbilling.removeRuleBody', { country: rule.countryCode ?? '' })}
                      confirmLabel={t('fbilling.removeRule')}
                      onConfirm={async (reason) => {
                        await call((api) => api.POST('/founder/billing/dunning/{countryCode}/remove', { params: { path: { countryCode: rule.countryCode ?? '' } }, body: { reason } }));
                        overlay.closeAfterSave();
                      }}
                    />
                  </>
                )}
                <Button loading={busy} onClick={() => void save(overlay)} disabled={!isDefault && !/^[A-Za-z]{2}$/.test(country.trim())}>
                  {t('common.save')}
                </Button>
              </>
            )}
          </WithOverlay>
        ) : undefined
      }
    >
      <div className="stack">
        {isNew && (
          <Field label={t('countries.col.country')} required hint={t('fbilling.countryHint')}>
            <TextInput value={country} maxLength={2} autoCapitalize="characters" onChange={(e) => setCountry(e.target.value.toUpperCase())} />
          </Field>
        )}
        <Field label={t('fbilling.retries')} hint={t('fbilling.retriesHint')}>
          <TextInput value={retry} disabled={!manage} onChange={(e) => setRetry(e.target.value)} />
        </Field>
        <Field label={t('fbilling.reminders')} hint={t('fbilling.remindersHint')}>
          <TextInput value={remind} disabled={!manage} onChange={(e) => setRemind(e.target.value)} />
        </Field>
        <div className="founder-fields">
          <Field label={t('fbilling.grace')}>
            <TextInput inputMode="numeric" value={grace} disabled={!manage} onChange={(e) => setGrace(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label={t('fbilling.cancelAfter')}>
            <TextInput inputMode="numeric" value={cancelAfter} disabled={!manage} onChange={(e) => setCancelAfter(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        <label className="countries-toggle">
          <Toggle checked={reactivate} disabled={!manage} onCheckedChange={setReactivate} aria-label={t('fbilling.reactivate')} />
          <span>{t('fbilling.reactivate')}</span>
        </label>
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}

/** /founder/cobranca/faturas/[invoiceId] — an invoice, with void and manual settlement. */
export function FounderInvoiceOverlay({ mode, invoice, issuer }: { mode: 'intercepted' | 'page'; invoice: InvoiceDetail; issuer: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const [open, setOpen] = useState<'void' | 'paid' | null>(null);
  const manage = can('platform.invoice.manage', { kind: 'platform' });
  return (
    <>
      <InvoiceOverlay mode={mode} invoice={invoice} parentHref="/founder/cobranca" issuer={issuer} />
      {manage && invoice.status === 'open' && (
        <div className="founder-floating-actions">
          <Button variant="ghost" onClick={() => setOpen('void')}>
            {t('fbilling.void')}
          </Button>
          <Button onClick={() => setOpen('paid')}>{t('fbilling.markPaid')}</Button>
        </div>
      )}
      <ReasonModal
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        danger={open === 'void'}
        title={open === 'void' ? t('fbilling.void') : t('fbilling.markPaid')}
        confirmLabel={open === 'void' ? t('fbilling.void') : t('fbilling.markPaid')}
        onConfirm={async (reason) => {
          if (open === 'void') await call((api) => api.POST('/founder/invoices/{invoiceId}/void', { params: { path: { invoiceId: invoice.id } }, body: { reason } }));
          else await call((api) => api.POST('/founder/invoices/{invoiceId}/mark-paid', { params: { path: { invoiceId: invoice.id } }, body: { reason } }));
          router.refresh();
        }}
      />
    </>
  );
}
