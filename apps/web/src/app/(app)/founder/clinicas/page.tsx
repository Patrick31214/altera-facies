import type { Metadata } from 'next';
import { ClinicsScreen } from '@/features/founder/clinics/ClinicsScreen/ClinicsScreen';
import { clinicFiltersOf } from '@/features/founder/clinics/ClinicsScreen/clinicFiltersOf';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.clinics.title') };
}

/** The subscribing organizations (search and status filter live in the URL). */
export default async function FounderClinicsPage({ searchParams }: PageProps<'/founder/clinicas'>) {
  return <ClinicsScreen {...clinicFiltersOf(await searchParams)} />;
}
