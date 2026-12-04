import { OrgPayoutLoader, ReceivingScreen } from '@/features/payments/PaymentsScreens';

export default async function PayoutPage({ params }: PageProps<'/financeiro/recebimentos/repasses/[payoutId]'>) {
  const { payoutId } = await params;
  return (
    <>
      <ReceivingScreen />
      <OrgPayoutLoader mode="page" payoutId={payoutId} />
    </>
  );
}
