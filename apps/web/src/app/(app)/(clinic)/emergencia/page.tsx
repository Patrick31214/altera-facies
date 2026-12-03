import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { EmergencyPage } from '@/features/emergency/routes/EmergencyPage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.title') };
}

/** Emergency Assist (screen 9): works offline once opened. */
export default async function Page({ searchParams }: PageProps<'/emergencia'>) {
  return <EmergencyPage searchParams={await searchParams} />;
}
