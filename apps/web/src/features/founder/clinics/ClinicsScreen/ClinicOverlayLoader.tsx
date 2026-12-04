import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { ClinicOverlay } from '../ClinicOverlay';
import { overrideRows } from '../overrides';
import { UUID } from './shared';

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
