import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AssignOverlay } from '@/features/messaging/AssignOverlay';
import { ConversationView } from '@/features/messaging/ConversationView';
import { UUID } from '@/features/messaging/types';

/** Opened directly: the conversation with the assign dialog over it. */
export default async function AssignPage({ params }: PageProps<'/mensagens/[conversationId]/atribuir'>) {
  const { conversationId } = await params;
  if (!UUID.test(conversationId)) notFound();
  return (
    <Suspense>
      <ConversationView key={conversationId} conversationId={conversationId} />
      <AssignOverlay mode="page" conversationId={conversationId} />
    </Suspense>
  );
}
