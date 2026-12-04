import { PromotionsViewDeferred } from './PromotionsViewDeferred';
import { renderPromotionsScreen } from './PromotionsScreenBase';

/** PromotionsScreen under an overlay opened by direct load: the same page, its view hydrating after the overlay. */
export function PromotionsBackdrop(props: Parameters<typeof renderPromotionsScreen>[1]) {
  return renderPromotionsScreen(PromotionsViewDeferred, props);
}
