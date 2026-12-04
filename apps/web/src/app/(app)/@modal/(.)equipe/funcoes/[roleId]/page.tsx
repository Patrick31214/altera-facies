import { RoleOverlayRoute } from '@/features/team/routes/RoleOverlayRoute';

export default async function Page({ params }: PageProps<'/equipe/funcoes/[roleId]'>) {
  const { roleId } = await params;
  return <RoleOverlayRoute space="organization" mode="intercepted" roleId={roleId} />;
}
