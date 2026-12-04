import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { NewLinkSheet } from '@/features/passport/NewLinkSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/passaporte/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <NewLinkSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
