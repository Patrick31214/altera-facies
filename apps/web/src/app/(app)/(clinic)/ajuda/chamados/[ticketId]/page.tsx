import { HelpScreen, TicketLoader, helpParamsOf } from '@/features/support/help/HelpScreen';

/** A ticket opened directly (e.g. from a notification): the help page with the ticket over it. */
export default async function TicketPage({ params, searchParams }: PageProps<'/ajuda/chamados/[ticketId]'>) {
  const { ticketId } = await params;
  return (
    <>
      <HelpScreen params={helpParamsOf(await searchParams)} />
      <TicketLoader mode="page" ticketId={ticketId} />
    </>
  );
}
