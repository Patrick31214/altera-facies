import { DeskScreen } from '@/features/support/desk/DeskScreen/DeskScreen';
import { KbEditorLoader } from '@/features/support/desk/DeskScreen/KbEditorLoader';
import { deskParamsOf } from '@/features/support/desk/params';

/** An article (or /novo) opened directly: the desk with the editor over it. */
export default async function FounderSupportArticlePage({ params, searchParams }: PageProps<'/founder/suporte/artigos/[articleId]'>) {
  const { articleId } = await params;
  return (
    <>
      <DeskScreen params={deskParamsOf(await searchParams)} />
      <KbEditorLoader mode="page" articleId={articleId} />
    </>
  );
}
