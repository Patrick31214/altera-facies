import type { PlansViewKey } from './PlanEditor';
import { renderPlansScreen } from './PlansScreenBase';
import { PlansView } from './PlansView';

export { plansViewOf } from './PlansScreenBase';

/** Screen 15: plans, codes, links and usage prices. */
export function PlansScreen(props: { view?: PlansViewKey; planId?: string | null }) {
  return renderPlansScreen(PlansView, props);
}
