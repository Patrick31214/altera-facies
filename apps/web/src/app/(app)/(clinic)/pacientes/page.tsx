import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PatientsList } from '@/features/patients/PatientsList';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('patients.title') };
}

export default function PatientsPage() {
  return (
    <Suspense>
      <PatientsList />
    </Suspense>
  );
}
