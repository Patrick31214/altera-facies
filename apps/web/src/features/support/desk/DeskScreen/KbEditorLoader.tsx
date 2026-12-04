import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { KbEditorOverlay } from '../KbOverlays';

export async function KbEditorLoader({ mode, articleId }: { mode: 'intercepted' | 'page'; articleId: string }) {
  const api = await serverApi();
  const settings = await load(api.GET('/founder/support/settings'));
  if (articleId === 'novo') return <KbEditorOverlay mode={mode} article={null} categories={settings?.categories ?? []} />;
  if (!/^[0-9a-f-]{36}$/i.test(articleId)) notFound();
  const article = await load(api.GET('/founder/help/articles/{articleId}', { params: { path: { articleId } } }));
  if (!article) notFound();
  return <KbEditorOverlay key={article.id} mode={mode} article={article} categories={settings?.categories ?? []} />;
}
