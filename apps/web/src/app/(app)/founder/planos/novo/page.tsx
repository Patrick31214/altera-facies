import { NewPlanOverlayLoader } from '@/features/founder/plans/PlanOverlays';
import { PlansBackdrop } from '@/features/founder/plans/PlansBackdrop';

/** "Novo plano" opened directly: the plans page with the overlay over it. */
export default function NewPlanPage() {
  return (
    <>
      <PlansBackdrop />
      <NewPlanOverlayLoader mode="page" />
    </>
  );
}
