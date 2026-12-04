import { ClinicOverlayLoader } from '@/features/founder/clinics/ClinicsScreen/ClinicOverlayLoader';
import { ClinicsBackdrop } from '@/features/founder/clinics/ClinicsScreen/ClinicsBackdrop';

/** A clinic opened directly: the clinics list with its overlay over it. */
export default async function ClinicPage({ params }: PageProps<'/founder/clinicas/[organizationId]'>) {
  const { organizationId } = await params;
  return (
    <>
      <ClinicsBackdrop />
      <ClinicOverlayLoader mode="page" organizationId={organizationId} />
    </>
  );
}
