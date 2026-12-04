import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { IssueDocumentSheet } from '@/features/documents/IssueDocumentSheet';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';

/** Opened directly: the record with the issue sheet over it. */
export default async function IssueDocumentPage({
  params,
}: PageProps<'/pacientes/[patientId]/documentos/novo'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <IssueDocumentSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
