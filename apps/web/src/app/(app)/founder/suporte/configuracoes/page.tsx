import { DeskBackdrop } from '@/features/support/desk/DeskScreen/DeskBackdrop';
import { SettingsLoader } from '@/features/support/desk/DeskScreen/SettingsLoader';
import { deskParamsOf } from '@/features/support/desk/params';

/** Support settings opened directly: the desk with the sheet over it. */
export default async function FounderSupportSettingsPage({ searchParams }: PageProps<'/founder/suporte/configuracoes'>) {
  return (
    <>
      <DeskBackdrop params={deskParamsOf(await searchParams)} />
      <SettingsLoader mode="page" />
    </>
  );
}
