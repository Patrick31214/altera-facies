import { ClinicsScreen, NewClinicOverlay } from '@/features/founder/clinics/ClinicsScreen';

/** "Nova clínica" opened directly: the clinics list with the overlay over it. */
export default function NewClinicPage() {
  return (
    <>
      <ClinicsScreen />
      <NewClinicOverlay mode="page" />
    </>
  );
}
