import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientRecordBackdrop } from '@/features/patients/PatientRecordBackdrop';
import { UUID } from '@/features/patients/types';
import { PhotoCompareSheet } from '@/features/photos/PhotoCompareSheet';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('photos.compare.title') };
}

/** Before and after opened directly: the patient record underneath, the comparison over it. */
export default async function Page({ params, searchParams }: PageProps<'/pacientes/[patientId]/fotos/comparar'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && UUID.test(v) ? v : null);
  return (
    <Suspense>
      <PatientRecordBackdrop patientId={patientId} />
      <PhotoCompareSheet mode="page" patientId={patientId} before={one(sp.antes)} after={one(sp.depois)} />
    </Suspense>
  );
}
