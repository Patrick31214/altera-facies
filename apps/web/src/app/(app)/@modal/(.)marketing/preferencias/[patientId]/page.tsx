import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PreferencesSheet } from '@/features/marketing/PreferencesSheet';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/marketing/preferencias/[patientId]'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <PreferencesSheet mode="intercepted" patientId={patientId} />
    </Suspense>
  );
}
