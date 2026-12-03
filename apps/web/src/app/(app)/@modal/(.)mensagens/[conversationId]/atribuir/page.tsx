import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AssignOverlay } from '@/features/messaging/AssignOverlay';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/mensagens/[conversationId]/atribuir'>) {
  const { conversationId } = await params;
  if (!UUID.test(conversationId)) notFound();
  return (
    <Suspense>
      <AssignOverlay mode="intercepted" conversationId={conversationId} />
    </Suspense>
  );
}
