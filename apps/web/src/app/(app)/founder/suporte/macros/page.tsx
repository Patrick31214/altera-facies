import { DeskScreen, MacrosLoader, deskParamsOf } from '@/features/support/desk/DeskScreen';

/** Macros opened directly: the desk with the sheet over it. */
export default async function FounderSupportMacrosPage({ searchParams }: PageProps<'/founder/suporte/macros'>) {
  return (
    <>
      <DeskScreen params={deskParamsOf(await searchParams)} />
      <MacrosLoader mode="page" />
    </>
  );
}
