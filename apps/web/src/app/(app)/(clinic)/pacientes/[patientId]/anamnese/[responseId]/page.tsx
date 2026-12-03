import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AnamnesisSheet } from '@/features/patients/AnamnesisSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly: the record with the anamnesis form over it. */
export default async function AnamnesisPage({ params }: PageProps<'/pacientes/[patientId]/anamnese/[responseId]'>) {
  const { patientId, responseId } = await params;
  if (!UUID.test(patientId) || !UUID.test(responseId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <AnamnesisSheet mode="page" patientId={patientId} responseId={responseId} />
    </Suspense>
  );
}
