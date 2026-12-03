import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SegmentsBackdrop } from '@/features/marketing/Backdrops';
import { PreferencesSheet } from '@/features/marketing/PreferencesSheet';
import { UUID } from '@/features/messaging/types';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default async function Page({ params }: PageProps<'/marketing/preferencias/[patientId]'>) {
  const { patientId } = await params;
  if (!UUID.test(patientId)) notFound();
  return (
    <Suspense>
      <SegmentsBackdrop />
      <PreferencesSheet mode="page" patientId={patientId} />
    </Suspense>
  );
}
