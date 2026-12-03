import { PartnerLoader } from '@/features/partners/PartnersScreen/PartnerLoader';
import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';

/** One partner opened directly: the list with its sheet over it. */
export default async function Page({ params }: PageProps<'/founder/parceiros/[partnerId]'>) {
  const { partnerId } = await params;
  return (
    <>
      <PartnersScreen kind="partner" />
      <PartnerLoader mode="page" kind="partner" partnerId={partnerId} />
    </>
  );
}
