import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { ChargeOverlay, NewChargeOverlay, PagarmeConnectOverlay, ReceivingView } from './ReceivingView';
import { DisputeOverlay, OrgPayoutOverlay } from './DisputesPayouts';

/** Loads /financeiro/recebimentos (receiving accounts and charges). */
export async function ReceivingScreen() {
  const api = await serverApi();
  const [accounts, charges, disputes, payouts] = await Promise.all([
    load(api.GET('/org/payments/accounts')),
    load(api.GET('/org/payments/charges', { params: { query: { limit: 25 } } })),
    load(api.GET('/org/payments/disputes')),
    load(api.GET('/org/payments/payouts', { params: { query: { limit: 10 } } })),
  ]);
  if (!accounts) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('payments.title')} actions={<ClinicTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <ReceivingView accounts={accounts} charges={charges} disputes={disputes} payouts={payouts} />;
}

export async function NewChargeLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const accounts = await load(api.GET('/org/payments/accounts'));
  if (!accounts) notFound();
  const active = accounts.accounts.find((a) => a.isDefault && a.status === 'active') ?? accounts.accounts.find((a) => a.status === 'active');
  const methods = accounts.available.find((p) => p.provider === active?.provider)?.methods ?? [];
  return <NewChargeOverlay mode={mode} currency={accounts.currency} methods={methods} />;
}

export async function ChargeLoader({ mode, chargeId }: { mode: 'intercepted' | 'page'; chargeId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(chargeId)) notFound();
  const api = await serverApi();
  const charge = await load(api.GET('/org/payments/charges/{chargeId}', { params: { path: { chargeId } } }));
  if (!charge) notFound();
  return <ChargeOverlay mode={mode} charge={charge} />;
}

export function PagarmeLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  return <PagarmeConnectOverlay mode={mode} />;
}

const UUID = /^[0-9a-f-]{36}$/i;

export async function DisputeLoader({ mode, disputeId }: { mode: 'intercepted' | 'page'; disputeId: string }) {
  if (!UUID.test(disputeId)) notFound();
  const api = await serverApi();
  const dispute = await load(api.GET('/org/payments/disputes/{disputeId}', { params: { path: { disputeId } } }));
  if (!dispute) notFound();
  return <DisputeOverlay mode={mode} dispute={dispute} />;
}

export async function OrgPayoutLoader({ mode, payoutId }: { mode: 'intercepted' | 'page'; payoutId: string }) {
  if (!UUID.test(payoutId)) notFound();
  const api = await serverApi();
  const payout = await load(api.GET('/org/payments/payouts/{payoutId}', { params: { path: { payoutId } } }));
  if (!payout) notFound();
  return <OrgPayoutOverlay mode={mode} payout={payout} />;
}
