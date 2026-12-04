import type { Metadata } from 'next';
import { InboxEmpty } from '@/features/messaging/InboxEmpty';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messaging.title') };
}

export default function MessagesPage() {
  return <InboxEmpty />;
}
