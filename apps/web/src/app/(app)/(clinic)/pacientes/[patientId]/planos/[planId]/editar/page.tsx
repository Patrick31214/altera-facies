import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanEditorSheet } from '@/features/beautyplan/PlanEditorSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly (a notification, a shared link): editing a Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/[planId]/editar'>) {
  const { patientId, planId } = await params;
  if (!UUID.test(patientId) || !UUID.test(planId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PlanEditorSheet mode="page" patientId={patientId} planId={planId} />
    </Suspense>
  );
}
