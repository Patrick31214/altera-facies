import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { EditPatientSheet } from '@/features/patients/EditPatientSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly: the record with the edit sheet over it. */
export default async function EditPatientPage({ params }: PageProps<'/pacientes/[patientId]/editar'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <EditPatientSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
