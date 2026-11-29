import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ComingSoonPage } from '@/components/ComingSoonPage';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { FOUNDER_COMING_SOON } from '@/components/shell/modules';
import { getT } from '@/lib/locale';

export async function generateMetadata({ params }: PageProps<'/founder/[section]'>): Promise<Metadata> {
  const { section } = await params;
  const key = FOUNDER_COMING_SOON.get(section);
  return key ? { title: (await getT())(key) } : {};
}

/** Growth and support areas of the Founder console are built in Build 4. */
export default async function FounderSectionPage({ params }: PageProps<'/founder/[section]'>) {
  const { section } = await params;
  const key = FOUNDER_COMING_SOON.get(section);
  if (!key) notFound();
  return <ComingSoonPage label={key} actions={<FounderTopActions />} />;
}
