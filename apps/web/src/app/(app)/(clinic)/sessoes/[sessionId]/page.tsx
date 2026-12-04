import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SessionPage } from '@/features/sessions/SessionPage';
import { UUID } from '@/features/sessions/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sessions.title') };
}

/** A session opened directly (deep link, notification, reload): the patient record underneath, the session over it. */
export default async function SessionRoute({ params }: PageProps<'/sessoes/[sessionId]'>) {
  const { sessionId } = await params;
  if (!UUID.test(sessionId)) notFound();
  return (
    <Suspense>
      <SessionPage sessionId={sessionId} />
    </Suspense>
  );
}
