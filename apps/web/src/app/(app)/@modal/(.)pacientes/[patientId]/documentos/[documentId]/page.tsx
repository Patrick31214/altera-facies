import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { DocumentSheet } from '@/features/documents/DocumentSheet';
import { UUID } from '@/features/patients/types';

export default async function Page({ params }: PageProps<'/pacientes/[patientId]/documentos/[documentId]'>) {
  const { patientId, documentId } = await params;
  if (!UUID.test(patientId) || !UUID.test(documentId)) notFound();
  return (
    <Suspense>
      <DocumentSheet mode="intercepted" patientId={patientId} documentId={documentId} />
    </Suspense>
  );
}
