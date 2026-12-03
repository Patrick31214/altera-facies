import { ClinicsView } from '../ClinicsView';
import { renderClinicsScreen } from './ClinicsScreenBase';

/** ClinicsScreen: the screen with its client view (see ClinicsScreenBase). */
export function ClinicsScreen(props: Parameters<typeof renderClinicsScreen>[1]) {
  return renderClinicsScreen(ClinicsView, props);
}
