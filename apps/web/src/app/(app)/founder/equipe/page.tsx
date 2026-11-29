import type { Metadata } from 'next';
import { TeamPage } from '@/features/team/TeamPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.platformTitle') };
}

export default async function Page({ searchParams }: PageProps<'/founder/equipe'>) {
  return <TeamPage space="platform" searchParams={await searchParams} />;
}
