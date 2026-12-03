import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AnamnesisSheet } from '@/features/patients/AnamnesisSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/anamnese/[responseId]'>) {
  const { patientId, responseId } = await params;
  if (!UUID.test(patientId) || !UUID.test(responseId)) notFound();
  return (
    <Suspense>
      <AnamnesisSheet mode="intercepted" patientId={patientId} responseId={responseId} />
    </Suspense>
  );
}
