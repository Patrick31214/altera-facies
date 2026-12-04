import { OrgPayoutLoader } from '@/features/payments/PaymentsScreens';

export default async function InterceptedPayout({ params }: PageProps<'/financeiro/recebimentos/repasses/[payoutId]'>) {
  const { payoutId } = await params;
  return <OrgPayoutLoader mode="intercepted" payoutId={payoutId} />;
}
