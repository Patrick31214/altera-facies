import { ClinicsViewDeferred } from '../ClinicsViewDeferred';
import { renderClinicsScreen } from './ClinicsScreenBase';

/** ClinicsScreen under an overlay opened by direct load: the same page, its view hydrating after the overlay. */
export function ClinicsBackdrop(props: Parameters<typeof renderClinicsScreen>[1]) {
  return renderClinicsScreen(ClinicsViewDeferred, props);
}
