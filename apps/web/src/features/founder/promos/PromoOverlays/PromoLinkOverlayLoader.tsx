import { load, serverApi } from '@/lib/api/server';
import { PromoLinkOverlay } from '../PromoLinkOverlay';
import { currentCodes } from './shared';

export async function PromoLinkOverlayLoader({ mode, parentHref, codeId }: { mode: 'intercepted' | 'page'; parentHref: string; codeId: string | null }) {
  const api = await serverApi();
  const [codes, plans] = await Promise.all([currentCodes(api), load(api.GET('/founder/plans', { params: { query: { view: 'all' } } }))]);
  return <PromoLinkOverlay mode={mode} parentHref={parentHref} codes={codes} plans={plans?.items ?? []} initialCodeId={codeId} />;
}
