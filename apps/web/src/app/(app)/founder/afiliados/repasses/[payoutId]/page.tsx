import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';
import { PayoutLoader } from '@/features/partners/PartnersScreen/PayoutLoader';

/** One payout (approve or reject), opened directly — notifications link here. */
export default async function Page({ params }: PageProps<'/founder/afiliados/repasses/[payoutId]'>) {
  const { payoutId } = await params;
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <PayoutLoader mode="page" payoutId={payoutId} />
    </>
  );
}
