import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { NewRequestSheet } from '@/features/lgpd/NewRequestSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly: the record with the "register a privacy request" sheet over it. */
export default async function NewPrivacyRequestPage({ params }: PageProps<'/pacientes/[patientId]/privacidade/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <NewRequestSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
