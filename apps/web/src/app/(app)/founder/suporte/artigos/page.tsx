import { DeskBackdrop } from '@/features/support/desk/DeskScreen/DeskBackdrop';
import { KbListLoader } from '@/features/support/desk/DeskScreen/KbListLoader';
import { deskParamsOf } from '@/features/support/desk/params';

/** The help-center articles opened directly: the desk with the sheet over it. */
export default async function FounderSupportArticlesPage({ searchParams }: PageProps<'/founder/suporte/artigos'>) {
  return (
    <>
      <DeskBackdrop params={deskParamsOf(await searchParams)} />
      <KbListLoader mode="page" />
    </>
  );
}
