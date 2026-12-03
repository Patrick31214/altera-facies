import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';
import { PhotoViewerSheet } from '@/features/photos/PhotoViewerSheet';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('photos.viewer.title') };
}

/** One photo opened directly: the patient record underneath, the photo over it. */
export default async function Page({ params }: PageProps<'/pacientes/[patientId]/fotos/[photoId]'>) {
  const { patientId, photoId } = await params;
  if (!UUID.test(patientId) || !UUID.test(photoId)) notFound();
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PhotoViewerSheet mode="page" patientId={patientId} photoId={photoId} />
    </Suspense>
  );
}
