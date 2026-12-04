import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';

export default async function InterceptedPromoCode({ params }: PageProps<'/founder/promocoes/codigos/[promoCodeId]'>) {
  const { promoCodeId } = await params;
  return <PromoCodeOverlayLoader mode="intercepted" parentHref="/founder/promocoes" promoCodeId={promoCodeId} />;
}
