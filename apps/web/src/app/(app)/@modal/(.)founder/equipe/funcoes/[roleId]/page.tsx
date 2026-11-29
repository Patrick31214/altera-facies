import { RoleOverlayRoute } from '@/features/team/routes';

export default async function Page({ params }: PageProps<'/founder/equipe/funcoes/[roleId]'>) {
  const { roleId } = await params;
  return <RoleOverlayRoute space="platform" mode="intercepted" roleId={roleId} />;
}
