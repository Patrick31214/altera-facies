import { notFound } from 'next/navigation';
import { ProtocolEditor } from '@/features/care/ProtocolEditor';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/cuidados/protocolos/[protocolId]'>) {
  const { protocolId } = await params;
  if (!UUID.test(protocolId)) notFound();
  return <ProtocolEditor mode="intercepted" protocolId={protocolId} />;
}
