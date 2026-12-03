import type { Metadata } from 'next';
import { AgendaBackdrop } from '@/features/agenda/AgendaBackdrop';
import { BookingOverlayRoute } from '@/features/agenda/routes/BookingOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.book.title') };
}

/** Opened directly: the agenda with this overlay over it. */
export default async function Page({ searchParams }: PageProps<'/agenda/nova'>) {
  const sp = await searchParams;
  return (
    <>
      <AgendaBackdrop searchParams={sp} />
      <BookingOverlayRoute mode="page" searchParams={sp} />
    </>
  );
}
