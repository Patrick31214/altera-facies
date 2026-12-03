import { TicketLoader } from '@/features/support/help/HelpScreen/TicketLoader';

export default async function InterceptedTicket({ params }: PageProps<'/ajuda/chamados/[ticketId]'>) {
  const { ticketId } = await params;
  return <TicketLoader mode="intercepted" ticketId={ticketId} />;
}
