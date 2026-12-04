import type { Metadata } from 'next';
import { TeamBackdrop } from '@/features/team/TeamBackdrop';
import { RoleOverlayRoute } from '@/features/team/routes/RoleOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('team.roleEyebrow') };
}

/** Opened directly: the roles tab with the role sheet over it. */
export default async function Page({ params }: PageProps<'/founder/equipe/funcoes/[roleId]'>) {
  const { roleId } = await params;
  return (
    <>
      <TeamBackdrop space="platform" searchParams={{ tab: 'funcoes' }} />
      <RoleOverlayRoute space="platform" mode="page" roleId={roleId} />
    </>
  );
}
