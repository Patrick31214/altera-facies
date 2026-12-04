import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanEditorSheet } from '@/features/beautyplan/PlanEditorSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly (a notification, a shared link): a new Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PlanEditorSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
