import { PartnerLoader } from '@/features/partners/PartnersScreen/PartnerLoader';

export default async function Intercepted({ params }: PageProps<'/founder/afiliados/[partnerId]'>) {
  const { partnerId } = await params;
  return <PartnerLoader mode="intercepted" kind="affiliate" partnerId={partnerId} />;
}
