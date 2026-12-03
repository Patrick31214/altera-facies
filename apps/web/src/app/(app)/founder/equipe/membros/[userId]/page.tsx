import type { Metadata } from 'next';
import { TeamBackdrop } from '@/features/team/TeamBackdrop';
import { MemberOverlayRoute } from '@/features/team/routes/MemberOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.memberEyebrow') };
}

/** Opened directly: the team page with the member sheet over it. */
export default async function Page({ params }: PageProps<'/founder/equipe/membros/[userId]'>) {
  const { userId } = await params;
  return (
    <>
      <TeamBackdrop space="platform" />
      <MemberOverlayRoute space="platform" mode="page" userId={userId} />
    </>
  );
}
