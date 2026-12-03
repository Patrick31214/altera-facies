import { HelpScreen } from '@/features/support/help/HelpScreen/HelpScreen';
import { NewTicketLoader } from '@/features/support/help/HelpScreen/NewTicketLoader';
import { helpParamsOf } from '@/features/support/help/HelpScreen/helpParamsOf';

/** "Abrir chamado" opened directly: the help page with the sheet over it. */
export default async function NewTicketPage({ searchParams }: PageProps<'/ajuda/novo'>) {
  return (
    <>
      <HelpScreen params={helpParamsOf(await searchParams)} />
      <NewTicketLoader mode="page" />
    </>
  );
}
