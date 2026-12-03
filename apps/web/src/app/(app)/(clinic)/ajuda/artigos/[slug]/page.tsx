import { ArticleLoader, HelpScreen, helpParamsOf } from '@/features/support/help/HelpScreen';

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
