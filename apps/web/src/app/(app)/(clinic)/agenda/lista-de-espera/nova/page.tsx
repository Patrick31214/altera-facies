import type { Metadata } from 'next';
import { AgendaPage } from '@/features/agenda/AgendaPage';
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
      <AgendaPage searchParams={sp} />
      <WaitlistEntryOverlayRoute mode="page" />
    </>
  );
}
