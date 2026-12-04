import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanEditorSheet } from '@/features/beautyplan/PlanEditorSheet';
import { UUID } from '@/features/patients/types';

/** Editing a Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/[planId]/editar'>) {
  const { patientId, planId } = await params;
  if (!UUID.test(patientId) || !UUID.test(planId)) notFound();
  return (
    <Suspense>
      <PlanEditorSheet mode="intercepted" patientId={patientId} planId={planId} />
    </Suspense>
  );
}
