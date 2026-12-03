import { InboxEmpty } from '@/features/messaging/InboxEmpty';
import { NewConversationOverlay } from '@/features/messaging/NewConversationOverlay';

export default function NewConversationPage() {
  return (
    <>
      <InboxEmpty />
      <NewConversationOverlay mode="page" />
    </>
  );
}
