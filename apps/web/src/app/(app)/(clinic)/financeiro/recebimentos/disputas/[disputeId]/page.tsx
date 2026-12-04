import { DisputeLoader, ReceivingScreen } from '@/features/payments/PaymentsScreens';

export default async function DisputePage({ params }: PageProps<'/financeiro/recebimentos/disputas/[disputeId]'>) {
  const { disputeId } = await params;
  return (
    <>
      <ReceivingScreen />
      <DisputeLoader mode="page" disputeId={disputeId} />
    </>
  );
}
