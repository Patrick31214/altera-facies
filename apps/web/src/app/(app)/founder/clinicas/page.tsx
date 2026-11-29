import type { Metadata } from 'next';
import { ClinicsScreen, clinicFiltersOf } from '@/features/founder/clinics/ClinicsScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.clinics.title') };
}

/** The subscribing organizations (search and status filter live in the URL). */
export default async function FounderClinicsPage({ searchParams }: PageProps<'/founder/clinicas'>) {
  return <ClinicsScreen {...clinicFiltersOf(await searchParams)} />;
}
