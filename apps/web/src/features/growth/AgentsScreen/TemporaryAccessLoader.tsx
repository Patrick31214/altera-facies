import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { TemporaryAccessOverlay } from '../TemporaryAccessOverlay';

/** /founder/agentes/acesso-temporario: create a link and see the temporary accesses. */
export async function TemporaryAccessLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [catalog, list] = await Promise.all([
    load(api.GET('/team/permissions')),
    load(api.GET('/founder/temporary-access')),
  ]);
  if (!catalog) notFound();
  return <TemporaryAccessOverlay mode={mode} catalog={catalog.items} list={list?.items ?? []} />;
}
