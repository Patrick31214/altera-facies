import { DeskView } from '../DeskView';
import { renderDeskScreen } from './DeskScreenBase';

/** DeskScreen: the screen with its client view (see DeskScreenBase). */
export function DeskScreen(props: Parameters<typeof renderDeskScreen>[1]) {
  return renderDeskScreen(DeskView, props);
}
