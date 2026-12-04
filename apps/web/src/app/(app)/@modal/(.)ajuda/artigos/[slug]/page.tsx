import { ArticleLoader } from '@/features/support/help/HelpScreen/ArticleLoader';

export default async function InterceptedArticle({ params }: PageProps<'/ajuda/artigos/[slug]'>) {
  const { slug } = await params;
  return <ArticleLoader mode="intercepted" slug={slug} />;
}
