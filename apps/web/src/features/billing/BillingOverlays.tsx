'use client';

import { Button, DataTable, Field, MetricRow, Pill, SegmentedControl, TextInput } from '@af/ui';
import { useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, useFmt } from '../founder/shared';
import { Notice } from '../network/Notice';
import { INVOICE_STATUS } from './status';
import type { BillingSubscription, InvoiceDetail, Offers } from './types';
import './billing.css';

type Cycle = 'monthly' | 'annual';

/** /assinatura/planos — choose a plan priced in the clinic's country: checkout, or change of plan. */
export function PlansOverlay({ mode, offers, current, referralCode }: { mode: 'intercepted' | 'page'; offers: Offers; current: BillingSubscription | null; referralCode: string | null }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const [cycle, setCycle] = useState<Cycle>(current?.billingCycle ?? 'monthly');
  const [planId, setPlanId] = useState<string>(current?.planId ?? offers.items[0]?.planId ?? '');
  const [promo, setPromo] = useState('');
  const [preview, setPreview] = useState<{ firstChargeCents: number; discountCents: number; trialDays: number; firstChargeAt: string; currency: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const changing = Boolean(current && current.status !== 'incomplete');

  useEffect(() => {
    if (!planId || changing) return;
    let alive = true;
    const timer = setTimeout(() => {
      call((api) => api.POST('/org/billing/checkout/preview', { body: { planId, billingCycle: cycle, ...(promo.trim() ? { promoCode: promo.trim() } : {}) } }))
        .then((p) => {
          if (!alive) return;
          setPreview(p);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!alive) return;
          setPreview(null);
          setError(e);
        });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [call, planId, cycle, promo, changing]);

  const submit = async (overlay: { closeAfterSave: (m?: string) => void }) => {
    setBusy(true);
    setError(null);
    try {
      if (changing) {
        await call((api) => api.POST('/org/billing/subscription/change-plan', { body: { planId, billingCycle: cycle } }));
        overlay.closeAfterSave();
        return;
      }
      const r = await call((api) =>
        api.POST('/org/billing/checkout', { body: { planId, billingCycle: cycle, ...(promo.trim() ? { promoCode: promo.trim() } : {}), ...(referralCode ? { referralCode } : {}) } }),
      );
      // Card details are entered on the provider's page, never here.
      if (r.checkoutUrl) window.location.assign(r.checkoutUrl);
      else overlay.closeAfterSave(t('billing.subscribed'));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref="/assinatura"
      size="xl"
      eyebrow={t('billing.title')}
      title={changing ? t('billing.changePlan') : t('billing.choosePlan')}
      description={t('billing.plansBody', { currency: offers.currency })}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button variant="nacre" loading={busy} disabled={!planId || (current?.planId === planId && current.billingCycle === cycle)} onClick={() => void submit(overlay)}>
                {changing ? t('billing.confirmChange') : t('billing.subscribe')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <div className="stack stack--lg">
        {!offers.saleEnabled && <Notice tone="warn">{t('billing.notForSale')}</Notice>}
        <SegmentedControl
          aria-label={t('billing.cycle')}
          value={cycle}
          onValueChange={(v) => setCycle(v)}
          options={[
            { value: 'monthly', label: t('billing.monthly') },
            { value: 'annual', label: t('billing.annual') },
          ]}
        />
        <div className="billing-offers" role="radiogroup" aria-label={t('billing.plans')}>
          {offers.items.map((o) => {
            const price = cycle === 'monthly' ? o.priceMonthlyCents : o.priceAnnualCents;
            const selected = o.planId === planId;
            return (
              <button key={o.planId} type="button" role="radio" aria-checked={selected} className={`billing-offer${selected ? ' billing-offer--selected' : ''}`} onClick={() => setPlanId(o.planId)}>
                <span className="billing-offer__head">
                  <strong>{o.name}</strong>
                  {current?.planId === o.planId && <Pill tone="ok">{t('billing.current')}</Pill>}
                  {o.promoLabel && <Pill tone="toxin">{o.promoLabel}</Pill>}
                </span>
                <span className="billing-offer__price">
                  {fmt.money(price, o.currency)}
                  <span className="muted small">{cycle === 'annual' ? t('billing.perYear') : t('billing.perMonth')}</span>
                </span>
                {o.trialDays > 0 && !changing && <span className="small">{t('billing.trialDays', { n: o.trialDays })}</span>}
                {o.description && <span className="muted small">{o.description}</span>}
                <span className="billing-offer__features">
                  {o.entitlements
                    .filter((e) => e.enabled)
                    .slice(0, 8)
                    .map((e) => (
                      <span key={e.key} className="small">
                        {t(`billing.ent.${e.key.replace('.', '_')}` as MessageKey)}
                        {e.key.startsWith('limit.') ? ` · ${e.limitValue !== null ? fmt.int(e.limitValue) : t('billing.unlimited')}` : ''}
                      </span>
                    ))}
                </span>
              </button>
            );
          })}
        </div>
        {!changing && (
          <Field label={t('billing.promoCode')} optional>
            <TextInput value={promo} maxLength={40} autoCapitalize="characters" onChange={(e) => setPromo(e.target.value.toUpperCase())} />
          </Field>
        )}
        {preview && !changing && (
          <div className="billing-preview" aria-live="polite">
            {preview.trialDays > 0 && <MetricRow label={t('billing.trialDays', { n: preview.trialDays })} value={t('billing.firstChargeOn', { date: fmt.dateMedium(preview.firstChargeAt) })} />}
            {preview.discountCents > 0 && <MetricRow label={t('billing.discount')} value={`− ${fmt.money(preview.discountCents, preview.currency)}`} />}
            <MetricRow label={t('billing.firstCharge')} value={fmt.money(preview.firstChargeCents, preview.currency)} />
          </div>
        )}
        {changing && <p className="muted small">{t('billing.changeApplies')}</p>}
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}

/** /assinatura/faturas/[invoiceId] — the invoice and its receipt (printable), with "pay now". */
export function InvoiceOverlay({ mode, invoice, parentHref, issuer }: { mode: 'intercepted' | 'page'; invoice: InvoiceDetail; parentHref: string; issuer: string }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const st = INVOICE_STATUS[invoice.status];
  const pay = async (overlay: { closeAfterSave: (m?: string) => void }) => {
    setBusy(true);
    setError(null);
    try {
      const r = await call((api) => api.POST('/org/billing/invoices/{invoiceId}/pay', { params: { path: { invoiceId: invoice.id } }, body: {} }));
      if (r.status === 'paid') overlay.closeAfterSave(t('billing.paid'));
      else if (r.url) window.location.assign(r.url);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentHref}
      size="lg"
      eyebrow={invoice.status === 'paid' ? t('billing.receipt') : t('billing.invoice')}
      title={invoice.number}
      headerAside={<Pill tone={st?.tone ?? 'line'}>{t(st?.label ?? 'billing.invoice.open')}</Pill>}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => window.print()}>
                {t('billing.print')}
              </Button>
              {invoice.status === 'open' && (
                <Button variant="nacre" loading={busy} onClick={() => void pay(overlay)}>
                  {t('billing.payNow')}
                </Button>
              )}
            </>
          )}
        </WithOverlay>
      }
    >
      <article className="billing-receipt" aria-label={invoice.number}>
        <header className="billing-receipt__head">
          <div>
            <strong>{issuer}</strong>
            <p className="muted small">{invoice.status === 'paid' && invoice.receiptNumber ? t('billing.receiptNo', { n: invoice.receiptNumber }) : t('billing.dueOn', { date: fmt.dateMedium(invoice.dueAt) })}</p>
          </div>
          <div className="billing-receipt__customer">
            <strong>{invoice.customer.name}</strong>
            {invoice.customer.taxId && <span className="small">{invoice.customer.taxId}</span>}
            {invoice.customer.addressLines.map((l) => (
              <span key={l} className="small muted">
                {l}
              </span>
            ))}
          </div>
        </header>
        <p className="small">{t('billing.periodLine', { plan: invoice.planName, from: fmt.dateMedium(invoice.periodStart), to: fmt.dateMedium(invoice.periodEnd) })}</p>
        <DataTable
          caption={t('billing.lines')}
          density="compact"
          rows={invoice.lines.map((l, i) => ({ ...l, i }))}
          rowKey={(l) => String(l.i)}
          columns={[
            { key: 'd', header: t('billing.col.description'), cell: (l) => l.description },
            { key: 'q', header: t('billing.col.qty'), numeric: true, cell: (l) => fmt.int(l.quantity) },
            { key: 'a', header: t('billing.col.total'), numeric: true, cell: (l) => fmt.money(l.amountCents, invoice.currency) },
          ]}
        />
        <div className="billing-receipt__totals">
          {invoice.discountCents > 0 && <MetricRow label={t('billing.discount')} value={`− ${fmt.money(invoice.discountCents, invoice.currency)}`} />}
          <MetricRow label={t('billing.col.total')} value={fmt.money(invoice.totalCents, invoice.currency)} />
          {invoice.paidAt && <MetricRow label={t('billing.col.paidAt')} value={fmt.dateTime(invoice.paidAt)} />}
          {invoice.amountRefundedCents > 0 && <MetricRow label={t('billing.refunded')} value={fmt.money(invoice.amountRefundedCents, invoice.currency)} />}
        </div>
        {invoice.status === 'open' && invoice.lastFailureReason && <Notice tone="warn">{t('billing.lastFailure', { n: invoice.attemptCount })}</Notice>}
        <ActionError error={error} />
      </article>
    </RouteSheet>
  );
}
