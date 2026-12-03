import type { Metadata } from 'next';
import { TeamPage } from '@/features/team/TeamPage';
import { MemberOverlayRoute } from '@/features/team/routes/MemberOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.memberEyebrow') };
}

/** Opened directly: the team page with the member sheet over it. */
export default async function Page({ params }: PageProps<'/equipe/membros/[userId]'>) {
  const { userId } = await params;
  return (
    <>
      <TeamPage space="organization" />
      <MemberOverlayRoute space="organization" mode="page" userId={userId} />
    </>
  );
}
