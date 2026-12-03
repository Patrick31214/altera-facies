import type { Metadata } from 'next';
import { AgendaBackdrop } from '@/features/agenda/AgendaBackdrop';
import { TimeOffOverlayRoute } from '@/features/agenda/routes/TimeOffOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.block.title') };
}

/** Opened directly: the agenda with this overlay over it. */
export default async function Page({ searchParams }: PageProps<'/agenda/bloqueio'>) {
  const sp = await searchParams;
  return (
    <>
      <AgendaBackdrop searchParams={sp} />
      <TimeOffOverlayRoute mode="page" searchParams={sp} />
    </>
  );
}
