import { ClinicOverlayLoader } from '@/features/founder/clinics/ClinicsScreen/ClinicOverlayLoader';
import { ClinicsScreen } from '@/features/founder/clinics/ClinicsScreen/ClinicsScreen';

/** A clinic opened directly: the clinics list with its overlay over it. */
export default async function ClinicPage({ params }: PageProps<'/founder/clinicas/[organizationId]'>) {
  const { organizationId } = await params;
  return (
    <>
      <ClinicsScreen />
      <ClinicOverlayLoader mode="page" organizationId={organizationId} />
    </>
  );
}
