import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { ManagePage } from '@/features/emergency/routes/ManagePage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.manage.title') };
}

export default async function Page({ searchParams }: PageProps<'/emergencia/gestao'>) {
  return <ManagePage searchParams={await searchParams} />;
}
