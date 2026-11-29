import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { METER_KEYS } from './meters';
import { SpendLimitOverlay, UsagePriceOverlay, type LimitPrefill } from './SpendOverlays';
import { SpendView } from './SpendView';

type Api = Awaited<ReturnType<typeof serverApi>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Organization names for the filters and limits (the newest 200; others still show by id from the URL). */
async function organizationNames(api: Api): Promise<Record<string, string>> {
  const res = await load(api.GET('/founder/organizations', { params: { query: { limit: 200 } } }));
  return Object.fromEntries((res?.items ?? []).map((o) => [o.id, o.name]));
}

export function spendFiltersOf(sp: Record<string, string | string[] | undefined>) {
  const org = typeof sp.org === 'string' && UUID.test(sp.org) ? sp.org : null;
  const meter = typeof sp.medidor === 'string' && (METER_KEYS as readonly string[]).includes(sp.medidor) ? sp.medidor : null;
  return { organizationId: org, meterKey: meter };
}

/** Loads /founder/gastos. */
export async function SpendScreen({ organizationId = null, meterKey = null }: { organizationId?: string | null; meterKey?: string | null }) {
  const api = await serverApi();
  const [summary, prices, ledger, names] = await Promise.all([
    load(api.GET('/founder/spend/summary')),
    load(api.GET('/founder/usage-prices')),
    load(api.GET('/founder/spend/ledger', { params: { query: { limit: 50, ...(organizationId ? { organizationId } : {}), ...(meterKey ? { meterKey } : {}) } } })),
    organizationNames(api),
  ]);
  if (!summary || !ledger) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.spend.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  for (const o of [...summary.topOrganizations, ...summary.pausedOrganizations]) names[o.organizationId] ??= o.organizationName;
  return <SpendView summary={summary} meters={prices?.meters ?? null} ledger={ledger} orgNames={names} filters={{ organizationId, meterKey }} />;
}

export async function UsagePriceOverlayLoader({ mode, meterKey }: { mode: 'intercepted' | 'page'; meterKey: string }) {
  const api = await serverApi();
  const prices = await load(api.GET('/founder/usage-prices'));
  const meter = prices?.meters.find((m) => m.key === decodeURIComponent(meterKey));
  if (!meter) notFound();
  return <UsagePriceOverlay key={meter.key} mode={mode} meter={meter} />;
}

export function limitPrefillOf(sp: Record<string, string | string[] | undefined>): LimitPrefill {
  const s = (k: string) => (typeof sp[k] === 'string' ? (sp[k]) : '');
  const num = (k: string) => (/^\d+$/.test(s(k)) ? Number(s(k)) : null);
  return {
    scopeType: s('escopo') === 'organization' ? 'organization' : 'platform',
    organizationId: UUID.test(s('org')) ? s('org') : null,
    meterKey: s('medidor') === '*' || (METER_KEYS as readonly string[]).includes(s('medidor')) ? s('medidor') : '*',
    period: s('periodo') === 'day' ? 'day' : 'month',
    measure: s('medida') === 'amount' ? 'amount' : 'cost',
    limitCents: num('valor'),
    alertAtPct: Math.min(100, Math.max(1, num('alerta') ?? 80)),
  };
}

export async function SpendLimitOverlayLoader({ mode, prefill }: { mode: 'intercepted' | 'page'; prefill: LimitPrefill }) {
  const api = await serverApi();
  const names = await organizationNames(api);
  const orgs = Object.entries(names)
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return <SpendLimitOverlay key={JSON.stringify(prefill)} mode={mode} prefill={prefill} orgs={orgs} />;
}
