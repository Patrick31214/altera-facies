import { HelpScreen } from '@/features/support/help/HelpScreen/HelpScreen';
import { TicketLoader } from '@/features/support/help/HelpScreen/TicketLoader';
import { helpParamsOf } from '@/features/support/help/HelpScreen/helpParamsOf';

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
