import { ChargeLoader, ReceivingScreen } from '@/features/payments/PaymentsScreens';

export default async function ChargePage({ params }: PageProps<'/financeiro/recebimentos/cobrancas/[chargeId]'>) {
  const { chargeId } = await params;
  return (
    <>
      <ReceivingScreen />
      <ChargeLoader mode="page" chargeId={chargeId} />
    </>
  );
}
