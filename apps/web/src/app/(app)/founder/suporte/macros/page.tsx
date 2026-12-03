import { DeskScreen } from '@/features/support/desk/DeskScreen/DeskScreen';
import { MacrosLoader } from '@/features/support/desk/DeskScreen/MacrosLoader';
import { deskParamsOf } from '@/features/support/desk/params';

/** Macros opened directly: the desk with the sheet over it. */
export default async function FounderSupportMacrosPage({ searchParams }: PageProps<'/founder/suporte/macros'>) {
  return (
    <>
      <DeskScreen params={deskParamsOf(await searchParams)} />
      <MacrosLoader mode="page" />
    </>
  );
}
