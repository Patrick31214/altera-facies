import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { IssueDocumentSheet } from '@/features/documents/IssueDocumentSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/documentos/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <IssueDocumentSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
