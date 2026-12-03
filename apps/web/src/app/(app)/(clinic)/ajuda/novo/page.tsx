import { HelpScreen, NewTicketLoader, helpParamsOf } from '@/features/support/help/HelpScreen';

/** "Abrir chamado" opened directly: the help page with the sheet over it. */
export default async function NewTicketPage({ searchParams }: PageProps<'/ajuda/novo'>) {
  return (
    <>
      <HelpScreen params={helpParamsOf(await searchParams)} />
      <NewTicketLoader mode="page" />
    </>
  );
}
