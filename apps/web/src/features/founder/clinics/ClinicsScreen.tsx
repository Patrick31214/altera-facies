import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { ClinicOverlay } from './ClinicOverlay';
import { ClinicsView, type ClinicStatusFilter } from './ClinicsView';
import { NewClinicOverlay } from './NewClinicOverlay';
import { overrideRows } from './overrides';

export function clinicFiltersOf(sp: Record<string, string | string[] | undefined>): { q: string; status: ClinicStatusFilter } {
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 100) : '';
  const status = sp.status === 'active' || sp.status === 'suspended' || sp.status === 'deleted' ? sp.status : null;
  return { q, status };
}

/** Loads /founder/clinicas (search and status filter from the URL). */
export async function ClinicsScreen({ q = '', status = null }: { q?: string; status?: ClinicStatusFilter }) {
  const api = await serverApi();
  const first = await load(
    api.GET('/founder/organizations', { params: { query: { limit: 50, ...(q.length >= 2 ? { q } : {}), ...(status ? { status } : {}) } } }),
  );
  if (!first) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.clinics.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <ClinicsView key={`${q}|${status ?? ''}`} first={first} q={q} status={status} />;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Loads one organization for its overlay: details and units, subscription and its overrides, features, spend and billing. */
export async function ClinicOverlayLoader({ mode, organizationId }: { mode: 'intercepted' | 'page'; organizationId: string }) {
  if (!UUID.test(organizationId)) notFound();
  const api = await serverApi();
  const [org, subs, plans, provider, spend, entitlements] = await Promise.all([
    load(api.GET('/founder/organizations/{organizationId}', { params: { path: { organizationId } } })),
    load(api.GET('/founder/subscriptions', { params: { query: { organizationId, limit: 20 } } })),
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    load(api.GET('/founder/billing/provider')),
    load(api.GET('/founder/spend/summary')),
    // The resolved features (plan plus overrides), read inside the organization as the Founder.
    load(api.GET('/org/entitlements', { params: { header: { 'X-Org-Id': organizationId } } })),
  ]);
  if (!org && !subs?.items.length) notFound();
  const live = subs?.items.find((s) => s.status !== 'canceled') ?? null;
  const overrides = live ? await load(api.GET('/founder/subscriptions/{subscriptionId}/overrides', { params: { path: { subscriptionId: live.id } } })) : null;
  const paused = spend?.pausedOrganizations.find((p) => p.organizationId === organizationId) ?? null;
  return (
    <ClinicOverlay
      key={organizationId}
      mode={mode}
      data={{
        organizationId,
        org,
        subscriptions: subs?.items ?? [],
        entitlements,
        overrides: overrideRows(overrides?.overrides ?? []),
        plans: plans?.items ?? [],
        provider,
        spendPaused: paused ? { reason: paused.reason, activatedAt: paused.activatedAt } : null,
      }}
    />
  );
}

export { NewClinicOverlay };
