import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SegmentsBackdrop } from '@/features/marketing/Backdrops';
import { SegmentSheet } from '@/features/marketing/SegmentSheet';
import { UUID } from '@/features/messaging/types';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default async function Page({ params }: PageProps<'/marketing/publicos/[segmentId]'>) {
  const { segmentId } = await params;
  if (!UUID.test(segmentId)) notFound();
  return (
    <Suspense>
      <SegmentsBackdrop />
      <SegmentSheet mode="page" segmentId={segmentId} />
    </Suspense>
  );
}
