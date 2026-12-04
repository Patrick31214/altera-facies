'use client';

import { Button, EmptyState, Icon, Pill, Sheet, useToast } from '@af/ui';
import { CaretRight, Wallet } from '@af/ui/icons';
import { useState } from 'react';
import { formatDate } from '@/lib/format';
import { mergeById } from '@/lib/lists';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePortal } from '@/lib/portal';
import { CHARGE_TONE, formatMoney, sortCharges, type PortalCharge } from '@/lib/records';

type Page = { items: readonly PortalCharge[]; nextCursor: string | null };

/**
 * "Pagamentos": the charges of every clinic the patient is linked to, the open ones first (each
 * goes to its payment page), then the paid ones with their receipt. A charge opens over the list
 * (`?cobranca=<id>`); the receipt is a PDF/A issued once and downloaded by a short-lived link.
 */
export function PaymentsList({ first, timeZone }: { first: Page; timeZone: string }) {
  const { t, locale, call } = usePortal();
  const toast = useToast();
  const viewer = useParamOverlay('cobranca');
  const [more, setMore] = useState<PortalCharge[]>([]);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState<string | null>(null);
  const charges = sortCharges(mergeById([...first.items, ...more]));
  const open = charges.find((c) => c.id === viewer.value) ?? null;
  const multi = new Set(charges.map((c) => c.clinicName)).size > 1;
  const money = (m: { amountCents: number; currency: string }) => formatMoney(m.amountCents, m.currency, locale);

  const loadMore = async () => {
    if (!cursor) return;
    setLoading('more');
    try {
      const page = await call((api) => api.GET('/portal/payments', { params: { query: { cursor } } }));
      setMore((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setLoading(null);
    }
  };

  const receipt = async (c: PortalCharge) => {
    setLoading(c.id);
    try {
      const r = await call((api, idem) => api.POST('/portal/patients/{patientId}/payments/{chargeId}/receipt', { params: { path: { patientId: c.patientId, chargeId: c.id } }, body: {}, headers: idem }));
      window.location.assign(r.url);
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setLoading(null);
    }
  };

  if (charges.length === 0) return <EmptyState icon={<Icon icon={Wallet} />} description={t('payments.none')} />;

  return (
    <>
      <ul className="portal-list portal-list--cards">
        {charges.map((c) => (
          <li key={c.id}>
            <button type="button" className={c.payUrl ? 'portal-tile portal-tile--attention' : 'portal-tile'} onClick={() => viewer.open(c.id)}>
              <Icon icon={Wallet} size={22} />
              <span className="portal-tile__text">
                <span className="portal-tile__title">{c.description}</span>
                <span className="portal-tile__meta">{[money(c.amount), multi ? c.clinicName : null, c.paidAt ? formatDate(c.paidAt, locale, timeZone) : t('payments.until', { date: formatDate(c.expiresAt, locale, timeZone) })].filter(Boolean).join(' · ')}</span>
              </span>
              {c.payUrl ? <span className="portal-tile__action">{t('payments.pay')}</span> : <Pill size="sm" tone={CHARGE_TONE[c.status]}>{t(`payments.status.${c.status}`)}</Pill>}
              <Icon icon={CaretRight} size={16} />
            </button>
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="ghost" loading={loading === 'more'} onClick={() => void loadMore()}>
          {t('common.loadMore')}
        </Button>
      )}
      {open && (
        <Sheet open size="md" onOpenChange={(o) => !o && viewer.close()} title={open.description} description={open.clinicName} closeLabel={t('common.close')}>
          <div className="stack">
            <p className="plan-invest__amount">{money(open.amount)}</p>
            <Pill tone={CHARGE_TONE[open.status]}>{t(`payments.status.${open.status}`)}</Pill>
            <dl className="sign-facts">
              {open.method && (
                <div>
                  <dt className="muted small">{t('payments.method')}</dt>
                  <dd>
                    {t(open.method === 'pix' ? 'payments.method.pix' : open.method === 'boleto' ? 'payments.method.boleto' : open.method === 'card' ? 'payments.method.card' : open.method === 'debit' ? 'payments.method.debit' : 'payments.method.other')}
                    {open.installments && open.installments > 1 ? ` · ${open.installments}×` : ''}
                  </dd>
                </div>
              )}
              {open.paidAt && (
                <div>
                  <dt className="muted small">{t('payments.paidOn')}</dt>
                  <dd>{formatDate(open.paidAt, locale, timeZone)}</dd>
                </div>
              )}
              {open.refunded.amountCents > 0 && (
                <div>
                  <dt className="muted small">{t('payments.refunded')}</dt>
                  <dd>{money(open.refunded)}</dd>
                </div>
              )}
              {!open.paidAt && (
                <div>
                  <dt className="muted small">{t('payments.dueLabel')}</dt>
                  <dd>{formatDate(open.expiresAt, locale, timeZone)}</dd>
                </div>
              )}
            </dl>
            {open.lastAttemptFailed && open.payUrl && <p className="af-error-text">{t('payments.attemptFailed')}</p>}
            {open.payUrl && (
              <Button variant="nacre" fullWidth href={open.payUrl}>
                {open.maxInstallments > 1 ? t('payments.payInstallments', { n: open.maxInstallments }) : t('payments.pay')}
              </Button>
            )}
            {open.receiptAvailable && (
              <Button variant="ghost" fullWidth loading={loading === open.id} onClick={() => void receipt(open)}>
                {t('payments.receipt')}
              </Button>
            )}
            {open.sourceType === 'beauty_plan' && open.sourceId && (
              <Button variant="quiet" fullWidth href={`/plano?plano=${open.sourceId}`}>
                {t('payments.openPlan')}
              </Button>
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
