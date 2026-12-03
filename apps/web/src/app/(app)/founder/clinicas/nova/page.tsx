import { ClinicsScreen } from '@/features/founder/clinics/ClinicsScreen/ClinicsScreen';
import { NewClinicOverlay } from '@/features/founder/clinics/NewClinicOverlay';

/** "Nova clínica" opened directly: the clinics list with the overlay over it. */
export default function NewClinicPage() {
  return (
    <>
      <ClinicsScreen />
      <NewClinicOverlay mode="page" />
    </>
  );
}
