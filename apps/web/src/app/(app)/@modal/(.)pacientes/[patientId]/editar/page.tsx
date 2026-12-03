import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { EditPatientSheet } from '@/features/patients/EditPatientSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/editar'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <EditPatientSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
