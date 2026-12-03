import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { DocumentSheet } from '@/features/documents/DocumentSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly (a notification, the ICP-Brasil return page): the record with the document over it. */
export default async function DocumentPage({
  params,
}: PageProps<'/pacientes/[patientId]/documentos/[documentId]'>) {
  const { patientId, documentId } = await params;
  if (!UUID.test(patientId) || !UUID.test(documentId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <DocumentSheet mode="page" patientId={patientId} documentId={documentId} />
    </Suspense>
  );
}
