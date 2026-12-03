import type { Metadata } from 'next';
import { QueuesScreen, queuesParamsOf } from '@/features/growth/QueuesScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('growth.queues.title') };
}

/** Build 4 — work queues with SLAs (?item= highlights the item a notification pointed to). */
export default async function FounderQueuesPage({ searchParams }: PageProps<'/founder/agentes/filas'>) {
  return <QueuesScreen params={queuesParamsOf(await searchParams)} />;
}
