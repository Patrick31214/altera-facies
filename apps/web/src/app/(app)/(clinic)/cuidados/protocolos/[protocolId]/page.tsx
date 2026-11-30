import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { CareDashboard } from '@/features/care/CareDashboard';
import { ProtocolEditor } from '@/features/care/ProtocolEditor';
import { UUID } from '@/features/messaging/types';

export default async function ProtocolPage({ params }: PageProps<'/cuidados/protocolos/[protocolId]'>) {
  const { protocolId } = await params;
  if (!UUID.test(protocolId)) notFound();
  return (
    <Suspense>
      <CareDashboard />
      <ProtocolEditor mode="page" protocolId={protocolId} />
    </Suspense>
  );
}
