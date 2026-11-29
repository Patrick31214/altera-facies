import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ComingSoonPage } from '@/components/ComingSoonPage';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { COMING_SOON_SLUGS } from '@/components/shell/modules';
import { getT } from '@/lib/locale';

export async function generateMetadata({ params }: PageProps<'/[module]'>): Promise<Metadata> {
  const { module } = await params;
  const key = COMING_SOON_SLUGS.get(module);
  return key ? { title: (await getT())(key) } : {};
}

export default async function ModulePage({ params }: PageProps<'/[module]'>) {
  const { module } = await params;
  const key = COMING_SOON_SLUGS.get(module);
  if (!key) notFound();
  return <ComingSoonPage label={key} actions={<ClinicTopActions />} />;
}
