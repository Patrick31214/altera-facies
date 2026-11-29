import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { ClinicOverlay } from './ClinicOverlay';
import { ClinicsView, type ClinicStatusFilter } from './ClinicsView';
import { NewClinicOverlay } from './NewClinicOverlay';
import { overridesFromAudit } from './overrides';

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

/** Loads one organization for its overlay: details and units (entering it as the Founder), subscription, features, spend and billing. */
export async function ClinicOverlayLoader({ mode, organizationId }: { mode: 'intercepted' | 'page'; organizationId: string }) {
  if (!UUID.test(organizationId)) notFound();
  const api = await serverApi();
  const header = { 'X-Org-Id': organizationId };
  const [org, units, subs, plans, provider, spend, entitlements] = await Promise.all([
    load(api.GET('/org', { params: { header } })),
    load(api.GET('/org/clinics', { params: { header, query: { view: 'current' } } })),
    load(api.GET('/founder/subscriptions', { params: { query: { organizationId, limit: 20 } } })),
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    load(api.GET('/founder/billing/provider')),
    load(api.GET('/founder/spend/summary')),
    // Secondary information: the resolved features. If the API cannot resolve them, the overlay still
    // opens (values show as "—") instead of failing as a whole.
    load(api.GET('/org/entitlements', { params: { header } })).catch(() => null),
  ]);
  // The list row carries the member count and the deleted flag (found by name, matched by id).
  let row = null;
  if (org && org.name.trim().length >= 2) {
    for (const status of [undefined, 'deleted'] as const) {
      const res = await load(api.GET('/founder/organizations', { params: { query: { q: org.name.trim().slice(0, 100), limit: 200, ...(status ? { status } : {}) } } }));
      row = res?.items.find((o) => o.id === organizationId) ?? null;
      if (row) break;
    }
  }
  if (!org && !subs?.items.length) notFound();
  const live = subs?.items.find((s) => s.status !== 'canceled') ?? null;
  const lastOverrides = live
    ? await load(api.GET('/founder/audit', { params: { query: { action: 'platform.subscription.set_overrides', targetId: live.id, limit: 1 } } }))
    : null;
  const paused = spend?.pausedOrganizations.find((p) => p.organizationId === organizationId) ?? null;
  return (
    <ClinicOverlay
      key={organizationId}
      mode={mode}
      data={{
        organizationId,
        org,
        row,
        units: units?.items ?? [],
        subscriptions: subs?.items ?? [],
        entitlements,
        overrides: overridesFromAudit(lastOverrides?.items[0]?.after ?? null),
        plans: plans?.items ?? [],
        provider,
        spendPaused: paused ? { reason: paused.reason, activatedAt: paused.activatedAt } : null,
      }}
    />
  );
}

export { NewClinicOverlay };
