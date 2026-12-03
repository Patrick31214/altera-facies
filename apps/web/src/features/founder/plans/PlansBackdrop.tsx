import { renderPlansScreen } from './PlansScreenBase';
import { PlansViewDeferred } from './PlansViewDeferred';

/** Screen 15 under an overlay opened by direct load: the view's code hydrates after the overlay's. */
export function PlansBackdrop() {
  return renderPlansScreen(PlansViewDeferred);
}
