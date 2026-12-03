import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientRecord } from '@/features/patients/PatientRecord';
import { UUID } from '@/features/patients/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  // The patient's name never goes into the tab title (shared screens, browser history).
  return { title: (await getT())('patients.record.title') };
}

export default async function PatientPage({ params }: PageProps<'/pacientes/[patientId]'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecord patientId={patientId} />
    </Suspense>
  );
}
