import { KbEditorLoader } from '@/features/support/desk/DeskScreen/KbEditorLoader';

export default async function InterceptedFounderSupportArticle({ params }: PageProps<'/founder/suporte/artigos/[articleId]'>) {
  const { articleId } = await params;
  return <KbEditorLoader mode="intercepted" articleId={articleId} />;
}
