import type { Metadata } from 'next';
import { AgendaPage } from '@/features/agenda/AgendaPage';
import { AppointmentOverlayRoute } from '@/features/agenda/routes/AppointmentOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.title') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The agenda; `?agendamento=<id>` (links from the Copilot) opens that appointment over it. */
export default async function Page({ searchParams }: PageProps<'/agenda'>) {
  const sp = await searchParams;
  const id = typeof sp.agendamento === 'string' && UUID.test(sp.agendamento) ? sp.agendamento : null;
  return (
    <>
      <AgendaPage searchParams={sp} />
      {id && <AppointmentOverlayRoute mode="page" appointmentId={id} searchParams={sp} />}
    </>
  );
}
