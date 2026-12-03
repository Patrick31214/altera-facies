import { PartnersScreen, PayoutLoader } from '@/features/partners/PartnersScreen';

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
