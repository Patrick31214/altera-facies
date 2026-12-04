import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { MacrosOverlay } from '../MacrosOverlay';

export async function MacrosLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [macros, settings] = await Promise.all([load(api.GET('/founder/support/macros', { params: { query: {} } })), load(api.GET('/founder/support/settings'))]);
  if (!macros) notFound();
  return <MacrosOverlay mode={mode} macros={macros.items} categories={settings?.categories ?? []} />;
}
