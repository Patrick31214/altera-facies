import { NewPlanOverlayLoader } from '@/features/founder/plans/PlanOverlays';
import { PlansScreen } from '@/features/founder/plans/PlansScreen';

/** "Nova promoção" opened directly: the plans page with the overlay over it. */
export default function NewPromotionPage() {
  return (
    <>
      <PlansScreen />
      <NewPlanOverlayLoader mode="page" promotion />
    </>
  );
}
