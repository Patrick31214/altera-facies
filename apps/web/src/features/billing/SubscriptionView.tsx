'use client';

import { Button, Card, DataTable, EmptyState, MetricRow, Pill, TopBar, useToast } from '@af/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { Notice } from '../network/Notice';
import { INVOICE_STATUS, SUB_STATUS } from './status';
import type { BillingStatus, Invoice, InvoicePage } from './types';
import './billing.css';

/** /assinatura — the clinic's plan, next charge, open invoices, receipts and payment method. */
export function SubscriptionView({ status, invoices }: { status: BillingStatus; invoices: InvoicePage | null }) {
  const { t, can, selection } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const search = useSearchParams();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const s = status.subscription;
  const target = selection.orgId ? { kind: 'organization' as const, orgId: selection.orgId } : undefined;
  const manage = can('billing.subscription.manage', target);
  const checkout = search.get('checkout');

  useEffect(() => {
    if (checkout === 'concluido') toast.success(t('billing.checkoutDone'));
    else if (checkout === 'cancelado') toast.info(t('billing.checkoutCanceled'));
  }, [checkout, t, toast]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const paged = usePaged<Invoice>(invoices ?? { items: [], nextCursor: null }, (cursor) => call((api) => api.GET('/org/billing/invoices', { params: { query: { cursor, limit: 25 } } })));
  // The oldest open invoice is the one to pay first (the banners only show when it is overdue).
  const overdue = [...status.openInvoices].sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0];

  return (
    <div className="page">
      <TopBar title={t('billing.title')} subtitle={s ? t('billing.subtitle', { plan: s.planName }) : t('billing.subtitleNone')} actions={<ClinicTopActions />} />
      {s?.status === 'suspended' && (
        <Notice tone="danger" title={t('billing.suspendedTitle')}>
          <p>{t('billing.suspendedBody')}</p>
          {overdue && (
            <Button href={`/assinatura/faturas/${overdue.id}`} variant="primary" size="sm">
              {t('billing.payNow')}
            </Button>
          )}
        </Notice>
      )}
      {s?.status === 'past_due' && (
        <Notice tone="warn" title={t('billing.pastDueTitle')}>
          <p>{t('billing.pastDueBody', { date: s.graceUntil ? fmt.dateMedium(s.graceUntil) : '—' })}</p>
          {overdue && (
            <Button href={`/assinatura/faturas/${overdue.id}`} variant="primary" size="sm">
              {t('billing.payNow')}
            </Button>
          )}
        </Notice>
      )}
      {s?.status === 'incomplete' && s.checkoutUrl && (
        <Notice tone="warn" title={t('billing.incompleteTitle')}>
          <p>{t('billing.incompleteBody')}</p>
          <Button href={s.checkoutUrl} variant="nacre" size="sm">
            {t('billing.continueCheckout')}
          </Button>
        </Notice>
      )}
      {!status.saleEnabled && !s && <Notice tone="neutral">{t('billing.notForSale')}</Notice>}

      <div className="page-split billing-align-start">
        <Card eyebrow={t('billing.planCard')} actions={s ? <Pill tone={SUB_STATUS[s.status]?.tone ?? 'line'}>{t(SUB_STATUS[s.status]?.label ?? 'billing.status.active')}</Pill> : undefined}>
          {s ? (
            <div className="stack">
              <div className="billing-plan">
                <strong className="billing-plan__name">{s.planName}</strong>
                <span className="billing-plan__price">
                  {fmt.money(s.unitPriceCents, s.currency)}
                  <span className="muted small">{s.billingCycle === 'annual' ? t('billing.perYear') : t('billing.perMonth')}</span>
                </span>
              </div>
              {s.trialEndsAt && s.status === 'trialing' && <MetricRow label={t('billing.trialEnds')} value={fmt.dateMedium(s.trialEndsAt)} />}
              <MetricRow label={s.cancelAtPeriodEnd ? t('billing.endsOn') : t('billing.nextCharge')} value={s.cancelAtPeriodEnd ? fmt.dateMedium(s.currentPeriodEnd) : `${fmt.money(s.nextChargeCents, s.currency)} · ${fmt.dateMedium(s.currentPeriodEnd)}`} />
              {s.promoCode && <MetricRow label={t('billing.promo')} value={s.discountCyclesRemaining ? t('billing.promoCycles', { code: s.promoCode, n: s.discountCyclesRemaining }) : s.promoCode} />}
              {manage && (
                <div className="billing-actions">
                  <Button href="/assinatura/planos" variant="ghost" size="sm">
                    {t('billing.changePlan')}
                  </Button>
                  {s.canManagePaymentMethod && (
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={busy === 'portal'}
                      onClick={() => void run('portal', async () => window.location.assign((await call((api) => api.POST('/org/billing/subscription/payment-method', { body: {} }))).url))}
                    >
                      {t('billing.paymentMethod')}
                    </Button>
                  )}
                  {s.cancelAtPeriodEnd ? (
                    <Button size="sm" loading={busy === 'resume'} onClick={() => void run('resume', () => call((api) => api.POST('/org/billing/subscription/resume', { body: {} })))}>
                      {t('billing.resume')}
                    </Button>
                  ) : (
                    s.status !== 'incomplete' && (
                      <Button variant="ghost" size="sm" onClick={() => setCancelOpen(true)}>
                        {t('billing.cancel')}
                      </Button>
                    )
                  )}
                </div>
              )}
              <ActionError error={error} />
            </div>
          ) : (
            <EmptyState
              title={t('billing.noPlanTitle')}
              description={t('billing.noPlanBody')}
              action={
                status.saleEnabled && can('billing.checkout.create', target) ? (
                  <Button href="/assinatura/planos" variant="nacre">
                    {t('billing.choosePlan')}
                  </Button>
                ) : undefined
              }
            />
          )}
        </Card>
        <Card eyebrow={t('billing.openInvoices')} count={status.openInvoices.length || undefined}>
          {status.openInvoices.length === 0 ? (
            <p className="muted small">{t('billing.nothingOpen')}</p>
          ) : (
            <ul className="billing-open">
              {status.openInvoices.map((i) => (
                <li key={i.id}>
                  <Link href={`/assinatura/faturas/${i.id}`} scroll={false}>
                    <strong>{i.number}</strong> · {fmt.money(i.totalCents, i.currency)}
                  </Link>
                  <span className="muted small">{t('billing.dueOn', { date: fmt.dateMedium(i.dueAt) })}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">{t('billing.dunningRule', { grace: status.dunning.graceDays, cancel: status.dunning.cancelAfterDays })}</p>
        </Card>
      </div>

      {invoices && (
        <Card eyebrow={t('billing.invoices')} id="faturas">
          {paged.rows.length === 0 ? (
            <EmptyState description={t('billing.noInvoices')} />
          ) : (
            <DataTable<Invoice>
              caption={t('billing.invoices')}
              rows={paged.rows}
              rowKey={(i) => i.id}
              nextCursor={paged.nextCursor}
              loadingMore={paged.loadingMore}
              onLoadMore={() => void paged.loadMore()}
              columns={[
                {
                  key: 'number',
                  header: t('billing.col.number'),
                  cell: (i) => (
                    <Link href={`/assinatura/faturas/${i.id}`} scroll={false}>
                      {i.number}
                    </Link>
                  ),
                },
                { key: 'period', header: t('billing.col.period'), hideOnMobile: true, cell: (i) => `${fmt.date(i.periodStart)} – ${fmt.date(i.periodEnd)}` },
                { key: 'total', header: t('billing.col.total'), numeric: true, cell: (i) => fmt.money(i.totalCents, i.currency) },
                { key: 'status', header: t('billing.col.status'), cell: (i) => <Pill tone={INVOICE_STATUS[i.status]?.tone ?? 'line'}>{t(INVOICE_STATUS[i.status]?.label ?? 'billing.invoice.open')}</Pill> },
                { key: 'paid', header: t('billing.col.paidAt'), hideOnMobile: true, cell: (i) => (i.paidAt ? fmt.dateMedium(i.paidAt) : '—') },
              ]}
            />
          )}
        </Card>
      )}

      <ReasonModal
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        danger
        title={t('billing.cancelTitle')}
        description={s ? t('billing.cancelBody', { date: fmt.dateMedium(s.currentPeriodEnd) }) : undefined}
        confirmLabel={t('billing.cancel')}
        onConfirm={async (reason) => {
          await call((api) => api.POST('/org/billing/subscription/cancel', { body: { reason } }));
          toast.success(t('common.saved'));
          router.refresh();
        }}
      />
    </div>
  );
}
