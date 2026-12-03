import { PromotionsView } from './PromotionsView';
import { renderPromotionsScreen } from './PromotionsScreenBase';

export { codesViewOf } from './PromotionsScreenBase';

/** PromotionsScreen: the screen with its client view (see PromotionsScreenBase). */
export function PromotionsScreen(props: Parameters<typeof renderPromotionsScreen>[1]) {
  return renderPromotionsScreen(PromotionsView, props);
}
