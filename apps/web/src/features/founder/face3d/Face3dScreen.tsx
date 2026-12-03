import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { Face3dView } from './Face3dView';
import { PackDetailOverlay } from './PackDetail';

/** Loads /founder/motor-3d: the 3D engine, the built-in reference heads and the licensed packs. */
export async function Face3dScreen() {
  const api = await serverApi();
  const [engine, packs, builtin] = await Promise.all([
    load(api.GET('/founder/face-engine')),
    load(api.GET('/founder/face-packs', { params: { query: { limit: 50 } } })),
    load(api.GET('/face3d/builtin-models', { params: { query: { include: 'none' } } })),
  ]);
  if (!engine || !packs) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('face3d.founder.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <Face3dView engine={engine} packs={packs} builtin={builtin?.items ?? null} />;
}

export async function PackDetailLoader({ mode, packId }: { mode: 'intercepted' | 'page'; packId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(packId)) notFound();
  const api = await serverApi();
  const pack = await load(api.GET('/founder/face-packs/{packId}', { params: { path: { packId } } }));
  if (!pack) notFound();
  return <PackDetailOverlay mode={mode} pack={pack} />;
}
