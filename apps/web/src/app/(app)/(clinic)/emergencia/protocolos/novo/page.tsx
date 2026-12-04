import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { ManagePage } from '@/features/emergency/routes/ManagePage';
import { ProtocolRoute } from '@/features/emergency/routes/ProtocolRoute';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.manage.newProtocol') };
}

export default async function Page({ searchParams }: PageProps<'/emergencia/protocolos/novo'>) {
  const sp = await searchParams;
  return (
    <>
      <ManagePage searchParams={{ tab: 'protocolos' }} />
      <ProtocolRoute mode="page" protocolId={null} searchParams={sp} />
    </>
  );
}
