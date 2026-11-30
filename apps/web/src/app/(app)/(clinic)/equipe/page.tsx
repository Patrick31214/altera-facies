import type { Metadata } from 'next';
import { TeamPage } from '@/features/team/TeamPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.title') };
}

export default async function Page({ searchParams }: PageProps<'/equipe'>) {
  return <TeamPage space="organization" searchParams={await searchParams} />;
}
