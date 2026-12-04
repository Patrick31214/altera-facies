import { PartnerLoader } from '@/features/partners/PartnersScreen/PartnerLoader';

export default async function Intercepted({ params }: PageProps<'/founder/parceiros/[partnerId]'>) {
  const { partnerId } = await params;
  return <PartnerLoader mode="intercepted" kind="partner" partnerId={partnerId} />;
}
