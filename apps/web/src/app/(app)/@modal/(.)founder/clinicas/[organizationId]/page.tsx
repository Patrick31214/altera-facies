import { ClinicOverlayLoader } from '@/features/founder/clinics/ClinicsScreen/ClinicOverlayLoader';

export default async function InterceptedClinic({ params }: PageProps<'/founder/clinicas/[organizationId]'>) {
  const { organizationId } = await params;
  return <ClinicOverlayLoader mode="intercepted" organizationId={organizationId} />;
}
