import { load, serverApi } from '@/lib/api/server';
import { NewPlanOverlay } from './NewPlanOverlay';

/** Server loader of the "Novo plano" / "Nova promoção" overlays (plans for the base plan, usage prices for the margin). */
export async function NewPlanOverlayLoader({ mode, promotion = false }: { mode: 'intercepted' | 'page'; promotion?: boolean }) {
  const api = await serverApi();
  const [plans, prices] = await Promise.all([
    load(api.GET('/founder/plans', { params: { query: { view: 'all' } } })),
    load(api.GET('/founder/usage-prices')),
  ]);
  return <NewPlanOverlay mode={mode} promotion={promotion} plans={plans?.items ?? []} meters={prices?.meters ?? []} />;
}
