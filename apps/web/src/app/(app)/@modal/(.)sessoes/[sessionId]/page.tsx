import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SessionSheet } from '@/features/sessions/SessionSheet';
import { UUID } from '@/features/sessions/types';

/** The session over the page it was opened from (agenda, patient record, notification); closing returns there. */
export default async function InterceptedSession({ params }: PageProps<'/sessoes/[sessionId]'>) {
  const { sessionId } = await params;
  if (!UUID.test(sessionId)) notFound();
  return (
    <Suspense>
      <SessionSheet mode="intercepted" sessionId={sessionId} />
    </Suspense>
  );
}
