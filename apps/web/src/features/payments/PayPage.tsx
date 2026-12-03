'use client';

import { Button, Card, Logo, MetricRow, Pill, Wordmark, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { MessageKey } from '@/i18n';
import { useT } from '@/lib/app-context';
import { CHARGE_STATUS } from '../billing/status';
import type { PublicCharge } from '../billing/types';
import { money } from '../founder/format';
import '../billing/billing.css';

/**
 * /pagar/[token] — the patient's payment page. The patient pays the clinic directly at the
 * provider's hosted page (card data never reaches us), or by Pix / boleto.
 */
export function PayPage({ token, charge, locale, returned }: { token: string; charge: PublicCharge; locale: string; returned: boolean }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState(charge);
  const [busy, setBusy] = useState(false);
  const st = CHARGE_STATUS[state.status];
  const open = ['pending', 'requires_action', 'failed'].includes(state.status);
  const refresh = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/v1/public/pay/${encodeURIComponent(token)}/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (res.ok) setState((await res.json()) as PublicCharge);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('pay.pixCopied'));
    } catch {
      toast.info(t('pay.pixSelect'));
    }
  };
  return (
    <main className="pay-page">
      <Card variant="raised">
        <div className="pay-card">
          <div className="billing-plan">
            <span className="brand-link">
              <Logo size={24} decorative />
              <Wordmark size="sm" />
            </span>
            <Pill tone={st?.tone ?? 'line'}>{t(st?.label ?? 'payments.status.pending')}</Pill>
          </div>
          <div>
            <p className="muted small">{state.clinicName}</p>
            <h1 className="af-title">{state.description}</h1>
          </div>
          <p className="pay-amount">{money(state.amountCents, locale, state.currency)}</p>
          {state.status === 'paid' && <p role="status">{t('pay.paid', { date: state.paidAt ? new Date(state.paidAt).toLocaleString(locale) : '' })}</p>}
          {returned && open && <p role="status">{t('pay.processing')}</p>}
          {open && (
            <div className="pay-actions">
              {state.checkoutUrl && (
                <Button href={state.checkoutUrl} variant="nacre">
                  {t('pay.payNow')}
                </Button>
              )}
              {state.pix && (
                <>
                  <MetricRow label={t('pay.pix')} value={state.pix.expiresAt ? t('pay.until', { date: new Date(state.pix.expiresAt).toLocaleString(locale) }) : ''} />
                  <p className="pay-pix">{state.pix.copyPaste}</p>
                  <Button variant="ghost" onClick={() => void copy(state.pix!.copyPaste)}>
                    {t('pay.copyPix')}
                  </Button>
                </>
              )}
              {state.boleto && (
                <Button variant="ghost" href={state.boleto.url}>
                  {t('pay.boleto')}
                </Button>
              )}
              <p className="muted small">{t('pay.methods', { methods: state.methods.map((m) => t(`countries.method.${m}` as MessageKey)).join(' · ') })}{state.maxInstallments > 1 ? ` · ${t('pay.installments', { n: state.maxInstallments })}` : ''}</p>
            </div>
          )}
          {(open || state.status === 'processing') && (
            <Button variant="ghost" size="sm" loading={busy} onClick={() => void refresh()}>
              {t('pay.alreadyPaid')}
            </Button>
          )}
          <p className="muted small">{t('pay.secure')}</p>
        </div>
      </Card>
    </main>
  );
}
