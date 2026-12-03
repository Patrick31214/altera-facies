import { PlansBackdrop } from '@/features/founder/plans/PlansBackdrop';
import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';

/** "Novo código" from the plans page, opened directly. */
export default function PlansNewCodePage() {
  return (
    <>
      <PlansBackdrop />
      <PromoCodeOverlayLoader mode="page" parentHref="/founder/planos" />
    </>
  );
}
