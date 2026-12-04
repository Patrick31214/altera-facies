import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { UUID } from '@/features/patients/types';
import { PhotoViewerSheet } from '@/features/photos/PhotoViewerSheet';

/** One photo over the page it was opened from (gallery, session, /fotos). */
export default async function Intercepted({ params }: PageProps<'/pacientes/[patientId]/fotos/[photoId]'>) {
  const { patientId, photoId } = await params;
  if (!UUID.test(patientId) || !UUID.test(photoId)) notFound();
  return (
    <Suspense>
      <PhotoViewerSheet mode="intercepted" patientId={patientId} photoId={photoId} />
    </Suspense>
  );
}
