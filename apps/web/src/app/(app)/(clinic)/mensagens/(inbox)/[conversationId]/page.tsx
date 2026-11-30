import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ConversationView } from '@/features/messaging/ConversationView';
import { UUID } from '@/features/messaging/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messaging.conversation.title') };
}

export default async function ConversationPage({ params }: PageProps<'/mensagens/[conversationId]'>) {
  const { conversationId } = await params;
  if (!UUID.test(conversationId)) notFound();
  return (
    <Suspense>
      <ConversationView key={conversationId} conversationId={conversationId} />
    </Suspense>
  );
}
