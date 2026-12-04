import { ArticleLoader } from '@/features/support/help/HelpScreen/ArticleLoader';
import { HelpScreen } from '@/features/support/help/HelpScreen/HelpScreen';
import { helpParamsOf } from '@/features/support/help/HelpScreen/helpParamsOf';

/** An article opened directly: the help page with the article over it. */
export default async function ArticlePage({ params, searchParams }: PageProps<'/ajuda/artigos/[slug]'>) {
  const { slug } = await params;
  return (
    <>
      <HelpScreen params={helpParamsOf(await searchParams)} />
      <ArticleLoader mode="page" slug={slug} />
    </>
  );
}
