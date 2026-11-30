import { DeskScreen, SettingsLoader, deskParamsOf } from '@/features/support/desk/DeskScreen';

/** Support settings opened directly: the desk with the sheet over it. */
export default async function FounderSupportSettingsPage({ searchParams }: PageProps<'/founder/suporte/configuracoes'>) {
  return (
    <>
      <DeskScreen params={deskParamsOf(await searchParams)} />
      <SettingsLoader mode="page" />
    </>
  );
}
