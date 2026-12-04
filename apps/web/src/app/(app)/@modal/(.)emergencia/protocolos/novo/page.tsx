import { ProtocolRoute } from '@/features/emergency/routes/ProtocolRoute';

export default async function Page({ searchParams }: PageProps<'/emergencia/protocolos/novo'>) {
  return <ProtocolRoute mode="intercepted" protocolId={null} searchParams={await searchParams} />;
}
