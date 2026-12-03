import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { KbListOverlay } from '../KbOverlays';

export async function KbListLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [list, settings] = await Promise.all([load(api.GET('/founder/help/articles', { params: { query: {} } })), load(api.GET('/founder/support/settings'))]);
  if (!list) notFound();
  return <KbListOverlay mode={mode} articles={list.items} categories={settings?.categories ?? []} />;
}
