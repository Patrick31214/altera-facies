import { PartnerLoader } from '@/features/partners/PartnersScreen/PartnerLoader';
import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';

/** One affiliate opened directly: the list with its sheet over it. */
export default async function Page({ params }: PageProps<'/founder/afiliados/[partnerId]'>) {
  const { partnerId } = await params;
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <PartnerLoader mode="page" kind="affiliate" partnerId={partnerId} />
    </>
  );
}
