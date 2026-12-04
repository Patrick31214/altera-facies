import type { Metadata } from 'next';
import { AgendaBackdrop } from '@/features/agenda/AgendaBackdrop';
import { WaitlistEntryOverlayRoute } from '@/features/agenda/routes/WaitlistEntryOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.waitlist.add') };
}

/** Opened directly: the agenda with this overlay over it. */
export default async function Page({ searchParams }: PageProps<'/agenda/lista-de-espera/nova'>) {
  const sp = await searchParams;
  return (
    <>
      <AgendaBackdrop searchParams={sp} />
      <WaitlistEntryOverlayRoute mode="page" />
    </>
  );
}
