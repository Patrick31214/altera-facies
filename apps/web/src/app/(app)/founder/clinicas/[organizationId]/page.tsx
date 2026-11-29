import { ClinicOverlayLoader, ClinicsScreen } from '@/features/founder/clinics/ClinicsScreen';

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
