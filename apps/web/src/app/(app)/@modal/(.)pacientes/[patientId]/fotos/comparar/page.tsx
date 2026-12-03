import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { UUID } from '@/features/patients/types';
import { PhotoCompareSheet } from '@/features/photos/PhotoCompareSheet';

/** Before and after over the page it was opened from. */
export default async function Intercepted({ params, searchParams }: PageProps<'/pacientes/[patientId]/fotos/comparar'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' && UUID.test(v) ? v : null);
  return (
    <Suspense>
      <PhotoCompareSheet mode="intercepted" patientId={patientId} before={one(sp.antes)} after={one(sp.depois)} />
    </Suspense>
  );
}
