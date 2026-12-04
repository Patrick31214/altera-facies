import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { SpendView } from '../SpendView';
import { organizationNames } from './shared';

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
