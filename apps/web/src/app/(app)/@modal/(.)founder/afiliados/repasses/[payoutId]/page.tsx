import { PayoutLoader } from '@/features/partners/PartnersScreen/PayoutLoader';

export default async function Intercepted({ params }: PageProps<'/founder/afiliados/repasses/[payoutId]'>) {
  const { payoutId } = await params;
  return <PayoutLoader mode="intercepted" payoutId={payoutId} />;
}
