import { NewPlanOverlayLoader } from '@/features/founder/plans/PlanOverlays';
import { PlansScreen } from '@/features/founder/plans/PlansScreen';

/** "Novo plano" opened directly: the plans page with the overlay over it. */
export default function NewPlanPage() {
  return (
    <>
      <PlansScreen />
      <NewPlanOverlayLoader mode="page" />
    </>
  );
}
