import type { Metadata } from 'next';
import { AgendaPage } from '@/features/agenda/AgendaPage';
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
      <AgendaPage searchParams={sp} />
      <BookingOverlayRoute mode="page" searchParams={sp} />
    </>
  );
}
