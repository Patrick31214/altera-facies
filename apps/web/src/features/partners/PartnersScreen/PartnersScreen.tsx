import { load, serverApi } from '@/lib/api/server';
import { PartnersView } from '../PartnersView';
import type { PartnerKind } from '../shared';
import { forbidden } from './shared';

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
