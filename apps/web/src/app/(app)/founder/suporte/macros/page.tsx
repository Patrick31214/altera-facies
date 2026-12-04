import { DeskBackdrop } from '@/features/support/desk/DeskScreen/DeskBackdrop';
import { MacrosLoader } from '@/features/support/desk/DeskScreen/MacrosLoader';
import { deskParamsOf } from '@/features/support/desk/params';

/** Macros opened directly: the desk with the sheet over it. */
export default async function FounderSupportMacrosPage({ searchParams }: PageProps<'/founder/suporte/macros'>) {
  return (
    <>
      <DeskBackdrop params={deskParamsOf(await searchParams)} />
      <MacrosLoader mode="page" />
    </>
  );
}
