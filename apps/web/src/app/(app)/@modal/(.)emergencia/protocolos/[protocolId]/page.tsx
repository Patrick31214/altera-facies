import { ProtocolRoute } from '@/features/emergency/routes/ProtocolRoute';

export default async function Page({ params, searchParams }: PageProps<'/emergencia/protocolos/[protocolId]'>) {
  const [{ protocolId }, sp] = await Promise.all([params, searchParams]);
  return <ProtocolRoute mode="intercepted" protocolId={protocolId} searchParams={sp} />;
}
