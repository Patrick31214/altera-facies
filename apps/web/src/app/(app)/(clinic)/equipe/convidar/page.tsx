import type { Metadata } from 'next';
import { TeamBackdrop } from '@/features/team/TeamBackdrop';
import { InviteOverlayRoute } from '@/features/team/routes/InviteOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.inviteTitle') };
}

/** Opened directly: the team page with the invite sheet over it. */
export default function Page() {
  return (
    <>
      <TeamBackdrop space="organization" />
      <InviteOverlayRoute space="organization" mode="page" />
    </>
  );
}
