import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanEditorSheet } from '@/features/beautyplan/PlanEditorSheet';
import { UUID } from '@/features/patients/types';

/** A new Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PlanEditorSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
