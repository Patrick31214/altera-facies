import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { UUID } from '@/features/patients/types';
import { PhotoCaptureSheet } from '@/features/photos/PhotoCaptureSheet';

/** Standardized photos over the page they were opened from (session, record); closing returns there. */
export default async function Intercepted({ params, searchParams }: PageProps<'/pacientes/[patientId]/fotos/nova'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && UUID.test(v) ? v : null);
  return (
    <Suspense>
      <PhotoCaptureSheet mode="intercepted" patientId={patientId} sessionId={one(sp.sessao)} />
    </Suspense>
  );
}
