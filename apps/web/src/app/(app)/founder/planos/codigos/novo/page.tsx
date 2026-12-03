import { PlansScreen } from '@/features/founder/plans/PlansScreen';
import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';

/** "Novo código" from the plans page, opened directly. */
export default function PlansNewCodePage() {
  return (
    <>
      <PlansScreen />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/planos" />
    </>
  );
}
