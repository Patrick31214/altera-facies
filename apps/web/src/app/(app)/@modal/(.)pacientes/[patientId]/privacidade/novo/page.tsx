import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { NewRequestSheet } from '@/features/lgpd/NewRequestSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/privacidade/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <NewRequestSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
