import { serverApi } from '@/lib/api/server';
import { SpendLimitOverlay, type LimitPrefill } from '../SpendOverlays';
import { organizationNames } from './shared';

export async function SpendLimitOverlayLoader({ mode, prefill }: { mode: 'intercepted' | 'page'; prefill: LimitPrefill }) {
  const api = await serverApi();
  const names = await organizationNames(api);
  const orgs = Object.entries(names)
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return <SpendLimitOverlay key={JSON.stringify(prefill)} mode={mode} prefill={prefill} orgs={orgs} />;
}
