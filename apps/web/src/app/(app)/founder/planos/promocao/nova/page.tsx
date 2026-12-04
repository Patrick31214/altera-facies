import { NewPlanOverlayLoader } from '@/features/founder/plans/PlanOverlays';
import { PlansBackdrop } from '@/features/founder/plans/PlansBackdrop';

/** "Nova promoção" opened directly: the plans page with the overlay over it. */
export default function NewPromotionPage() {
  return (
    <>
      <PlansBackdrop />
      <NewPlanOverlayLoader mode="page" promotion />
    </>
  );
}
