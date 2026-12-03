import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { getLocale } from '@/lib/locale';
import { ArticleOverlay } from '../ArticleOverlay';

export async function ArticleLoader({ mode, slug }: { mode: 'intercepted' | 'page'; slug: string }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) notFound();
  const api = await serverApi();
  const locale = await getLocale();
  const article = await load(api.GET('/help/articles/{slug}', { params: { path: { slug }, query: { locale } } }));
  if (!article) notFound();
  return <ArticleOverlay mode={mode} article={article} requestedLocale={locale} />;
}
