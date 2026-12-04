import { MemberOverlayRoute } from '@/features/team/routes/MemberOverlayRoute';

export default async function Page({ params }: PageProps<'/equipe/membros/[userId]'>) {
  const { userId } = await params;
  return <MemberOverlayRoute space="organization" mode="intercepted" userId={userId} />;
}
