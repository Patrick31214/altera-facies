import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';
import { PhotoCaptureSheet } from '@/features/photos/PhotoCaptureSheet';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('photos.capture.title') };
}

/** Standardized photos opened directly: the patient record underneath, the capture over it. */
export default async function Page({ params, searchParams }: PageProps<'/pacientes/[patientId]/fotos/nova'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && UUID.test(v) ? v : null);
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PhotoCaptureSheet mode="page" patientId={patientId} sessionId={one(sp.sessao)} />
    </Suspense>
  );
}
