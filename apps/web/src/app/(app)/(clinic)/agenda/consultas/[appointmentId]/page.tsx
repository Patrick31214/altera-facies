import type { Metadata } from 'next';
import { AgendaPage } from '@/features/agenda/AgendaPage';
import { AppointmentOverlayRoute } from '@/features/agenda/routes/AppointmentOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.appointment.eyebrow') };
}

/** Opened directly (link, reload, notification): the agenda with the appointment over it. */
export default async function Page({ params, searchParams }: PageProps<'/agenda/consultas/[appointmentId]'>) {
  const [{ appointmentId }, sp] = await Promise.all([params, searchParams]);
  return (
    <>
      <AgendaPage />
      <AppointmentOverlayRoute mode="page" appointmentId={appointmentId} searchParams={sp} />
    </>
  );
}
