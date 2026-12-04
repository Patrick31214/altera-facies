import { ChargeLoader } from '@/features/payments/PaymentsScreens';

export default async function InterceptedCharge({ params }: PageProps<'/financeiro/recebimentos/cobrancas/[chargeId]'>) {
  const { chargeId } = await params;
  return <ChargeLoader mode="intercepted" chargeId={chargeId} />;
}
