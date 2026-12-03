import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { NewPartnerOverlay, PartnerOverlay, PayoutOverlay, PayoutsOverlay, RulesOverlay } from './PartnerOverlays';
import { PartnersView } from './PartnersView';
import type { PartnerKind } from './shared';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYOUT_STATUSES = ['pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled'] as const;

async function forbidden() {
  const t = await getT();
  return (
    <div className="page">
      <TopBar title={t('partners.title')} actions={<FounderTopActions />} />
      <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
    </div>
  );
}

/** Loads /founder/afiliados or /founder/parceiros (screen 16). The trash view lives in the URL (?lixeira=1). */
export async function PartnersScreen({ kind, trash = false }: { kind: PartnerKind; trash?: boolean }) {
  const api = await serverApi();
  const [overview, first] = await Promise.all([
    load(api.GET('/founder/partners/overview', { params: { query: { kind } } })),
    load(api.GET('/founder/partners', { params: { query: { kind, limit: 50, ...(trash ? { status: 'deleted' as const } : {}) } } })),
  ]);
  if (!overview || !first) return forbidden();
  return <PartnersView key={`${kind}|${trash ? 1 : 0}`} kind={kind} overview={overview} first={first} trash={trash} />;
}

async function activeRules() {
  const api = await serverApi();
  return (await load(api.GET('/founder/commission-rules', { params: { query: { view: 'active' } } })))?.items ?? [];
}

export async function NewPartnerLoader({ mode, kind }: { mode: 'intercepted' | 'page'; kind: PartnerKind }) {
  return <NewPartnerOverlay mode={mode} kind={kind} rules={await activeRules()} />;
}

export async function PartnerLoader({ mode, partnerId }: { mode: 'intercepted' | 'page'; kind: PartnerKind; partnerId: string }) {
  if (!UUID.test(partnerId)) notFound();
  const api = await serverApi();
  const [data, rules] = await Promise.all([load(api.GET('/founder/partners/{partnerId}', { params: { path: { partnerId } } })), activeRules()]);
  if (!data) notFound();
  return <PartnerOverlay key={partnerId} mode={mode} kind={data.kind} data={data} rules={rules} />;
}

export async function RulesLoader({ mode, kind }: { mode: 'intercepted' | 'page'; kind: PartnerKind }) {
  const api = await serverApi();
  const [rules, program] = await Promise.all([activeRules(), load(api.GET('/founder/partners/program'))]);
  if (!program) notFound();
  return <RulesOverlay mode={mode} kind={kind} rules={rules} program={program} />;
}

export function payoutStatusOf(v: string | string[] | undefined): (typeof PAYOUT_STATUSES)[number] | null {
  const s = Array.isArray(v) ? v[0] : v;
  return (PAYOUT_STATUSES as readonly string[]).includes(s ?? '') ? (s as (typeof PAYOUT_STATUSES)[number]) : null;
}

export async function PayoutsLoader({ mode, status }: { mode: 'intercepted' | 'page'; status: (typeof PAYOUT_STATUSES)[number] | null }) {
  const api = await serverApi();
  const first = await load(api.GET('/founder/payouts', { params: { query: { limit: 50, ...(status ? { status } : {}) } } }));
  if (!first) notFound();
  return <PayoutsOverlay key={status ?? 'all'} mode={mode} first={first} status={status} />;
}

export async function PayoutLoader({ mode, payoutId }: { mode: 'intercepted' | 'page'; payoutId: string }) {
  if (!UUID.test(payoutId)) notFound();
  const api = await serverApi();
  const data = await load(api.GET('/founder/payouts/{payoutId}', { params: { path: { payoutId } } }));
  if (!data) notFound();
  return <PayoutOverlay key={payoutId} mode={mode} data={data} />;
}
