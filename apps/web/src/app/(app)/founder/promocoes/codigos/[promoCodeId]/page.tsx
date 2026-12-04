import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';
import { PromotionsBackdrop } from '@/features/founder/promos/PromotionsBackdrop';

/** A promo code opened directly: the promotions page with the code's overlay over it. */
export default async function PromoCodePage({ params }: PageProps<'/founder/promocoes/codigos/[promoCodeId]'>) {
  const { promoCodeId } = await params;
  return (
    <>
      <PromotionsBackdrop />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/promocoes" promoCodeId={promoCodeId} />
    </>
  );
}
