import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { ManagePage } from '@/features/emergency/routes/ManagePage';
import { ProtocolRoute } from '@/features/emergency/routes/ProtocolRoute';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.protocol.eyebrow') };
}

/** Opened directly (shared link, notification): the management page with the protocol over it. */
export default async function Page({ params, searchParams }: PageProps<'/emergencia/protocolos/[protocolId]'>) {
  const [{ protocolId }, sp] = await Promise.all([params, searchParams]);
  return (
    <>
      <ManagePage searchParams={{ tab: 'protocolos' }} />
      <ProtocolRoute mode="page" protocolId={protocolId} searchParams={sp} />
    </>
  );
}
