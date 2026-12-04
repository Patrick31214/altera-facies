import type { Metadata } from 'next';
import { AgendaBackdrop } from '@/features/agenda/AgendaBackdrop';
import { WaitlistOverlayRoute } from '@/features/agenda/routes/WaitlistOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.waitlist') };
}

/** Opened directly: the agenda with this overlay over it. */
export default async function Page({ searchParams }: PageProps<'/agenda/lista-de-espera'>) {
  const sp = await searchParams;
  return (
    <>
      <AgendaBackdrop searchParams={sp} />
      <WaitlistOverlayRoute mode="page" searchParams={sp} />
    </>
  );
}
