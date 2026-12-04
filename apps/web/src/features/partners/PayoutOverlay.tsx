'use client';

import { Button } from '@af/ui';
import { useState } from 'react';
import { RouteModal } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { WithOverlay, useFmt } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { KIND_PATH, PartnerError, PayoutPill, type PayoutDetail } from './shared';
import './partners.css';
import { LedgerTable } from './PartnerOverlays';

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
      title={`${data.partnerName ?? data.agentName ?? '—'} · ${fmt.money(data.amountCents, data.currency)}`}
      description={data.beneficiaryType === 'sales_agent' ? t('partners.payouts.salesAgent') : undefined}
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
