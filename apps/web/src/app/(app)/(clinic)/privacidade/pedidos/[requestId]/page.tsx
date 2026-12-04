import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PrivacyQueue } from '@/features/lgpd/PrivacyQueue';
import { RequestSheet } from '@/features/lgpd/RequestSheet';
import { UUID } from '@/features/patients/types';

/** Opened directly (a notification, a shared link): the queue with the request over it. */
export default async function PrivacyRequestPage({ params }: PageProps<'/privacidade/pedidos/[requestId]'>) {
  const { requestId } = await params;
  if (!UUID.test(requestId)) notFound();
  return (
    <Suspense>
      <PrivacyQueue />
      <RequestSheet mode="page" requestId={requestId} />
    </Suspense>
  );
}
