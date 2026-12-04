import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { EmergencyPage } from '@/features/emergency/routes/EmergencyPage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.title') };
}

/** An incident opened from a notification or the history (the same screen, offline-capable). */
export default async function Page({ params, searchParams }: PageProps<'/emergencia/intercorrencias/[incidentId]'>) {
  const { incidentId } = await params;
  return <EmergencyPage searchParams={await searchParams} incidentId={incidentId} />;
}
