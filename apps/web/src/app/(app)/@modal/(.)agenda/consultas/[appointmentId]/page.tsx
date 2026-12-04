import { AppointmentOverlayRoute } from '@/features/agenda/routes/AppointmentOverlayRoute';

export default async function Page({ params, searchParams }: PageProps<'/agenda/consultas/[appointmentId]'>) {
  const [{ appointmentId }, sp] = await Promise.all([params, searchParams]);
  return <AppointmentOverlayRoute mode="intercepted" appointmentId={appointmentId} searchParams={sp} />;
}
