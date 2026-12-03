import { ClinicsBackdrop } from '@/features/founder/clinics/ClinicsScreen/ClinicsBackdrop';
import { NewClinicOverlay } from '@/features/founder/clinics/NewClinicOverlay';

/** "Nova clínica" opened directly: the clinics list with the overlay over it. */
export default function NewClinicPage() {
  return (
    <>
      <ClinicsBackdrop />
      <NewClinicOverlay mode="page" />
    </>
  );
}
