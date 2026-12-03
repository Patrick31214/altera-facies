import { NewTicketLoader } from '@/features/support/help/HelpScreen';

export default function InterceptedNewTicket() {
  return <NewTicketLoader mode="intercepted" />;
}
