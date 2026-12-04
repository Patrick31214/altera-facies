import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';
import { PromotionsBackdrop } from '@/features/founder/promos/PromotionsBackdrop';

/** "Novo código" opened directly: the promotions page with the overlay over it. */
export default function NewPromoCodePage() {
  return (
    <>
      <PromotionsBackdrop />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/promocoes" />
    </>
  );
}
