import { DisputeLoader } from '@/features/payments/PaymentsScreens';

export default async function InterceptedDispute({ params }: PageProps<'/financeiro/recebimentos/disputas/[disputeId]'>) {
  const { disputeId } = await params;
  return <DisputeLoader mode="intercepted" disputeId={disputeId} />;
}
