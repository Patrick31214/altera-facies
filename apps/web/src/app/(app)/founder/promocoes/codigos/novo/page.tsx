import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';
import { PromotionsScreen } from '@/features/founder/promos/PromotionsScreen';

/** "Novo código" opened directly: the promotions page with the overlay over it. */
export default function NewPromoCodePage() {
  return (
    <>
      <PromotionsScreen />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/promocoes" />
    </>
  );
}
