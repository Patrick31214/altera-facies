import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { NewLinkSheet } from '@/features/passport/NewLinkSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly: the record with the new-link sheet over it. */
export default async function NewPassportLinkPage({ params }: PageProps<'/pacientes/[patientId]/passaporte/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <NewLinkSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
