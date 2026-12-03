import { DeskViewDeferred } from '../DeskViewDeferred';
import { renderDeskScreen } from './DeskScreenBase';

/** DeskScreen under an overlay opened by direct load: the same page, its view hydrating after the overlay. */
export function DeskBackdrop(props: Parameters<typeof renderDeskScreen>[1]) {
  return renderDeskScreen(DeskViewDeferred, props);
}
