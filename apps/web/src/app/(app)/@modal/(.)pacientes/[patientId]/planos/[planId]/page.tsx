import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanSheet } from '@/features/beautyplan/PlanSheet';
import { UUID } from '@/features/patients/types';

/** A Beauty Plan over the patient record. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/planos/[planId]'>) {
  const { patientId, planId } = await params;
  if (!UUID.test(patientId) || !UUID.test(planId)) notFound();
  return (
    <Suspense>
      <PlanSheet mode="intercepted" patientId={patientId} planId={planId} />
    </Suspense>
  );
}
