import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { RequestSheet } from '@/features/lgpd/RequestSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/privacidade/pedidos/[requestId]'>) {
  const { requestId } = await params;
  if (!UUID.test(requestId)) notFound();
  return (
    <Suspense>
      <RequestSheet mode="intercepted" requestId={requestId} />
    </Suspense>
  );
}
