import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PreviewSheet } from '@/features/beautyplan/PreviewSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly (a notification, a shared link): the patient’s view of a Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/[planId]/previa'>) {
  const { patientId, planId } = await params;
  if (!UUID.test(patientId) || !UUID.test(planId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PreviewSheet mode="page" patientId={patientId} planId={planId} />
    </Suspense>
  );
}
