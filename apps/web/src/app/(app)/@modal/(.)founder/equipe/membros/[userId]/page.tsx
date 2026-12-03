import { MemberOverlayRoute } from '@/features/team/routes/MemberOverlayRoute';

export default async function Page({ params }: PageProps<'/founder/equipe/membros/[userId]'>) {
  const { userId } = await params;
  return <MemberOverlayRoute space="platform" mode="intercepted" userId={userId} />;
}
