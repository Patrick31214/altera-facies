import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { TicketOverlay } from '../TicketOverlay';

export async function TicketLoader({ mode, ticketId }: { mode: 'intercepted' | 'page'; ticketId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(ticketId)) notFound();
  const api = await serverApi();
  const ticket = await load(api.GET('/org/support/tickets/{ticketId}', { params: { path: { ticketId } } }));
  if (!ticket) notFound();
  return <TicketOverlay mode={mode} ticket={ticket} />;
}
