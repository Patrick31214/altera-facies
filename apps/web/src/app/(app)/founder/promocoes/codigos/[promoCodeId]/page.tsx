import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';
import { PromotionsScreen } from '@/features/founder/promos/PromotionsScreen';

/** A promo code opened directly: the promotions page with the code's overlay over it. */
export default async function PromoCodePage({ params }: PageProps<'/founder/promocoes/codigos/[promoCodeId]'>) {
  const { promoCodeId } = await params;
  return (
    <>
      <PromotionsScreen />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/promocoes" promoCodeId={promoCodeId} />
    </>
  );
}
