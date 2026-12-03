import { Suspense } from 'react';
import { SegmentsBackdrop } from '@/features/marketing/Backdrops';
import { SegmentSheet } from '@/features/marketing/SegmentSheet';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default function Page() {
  return (
    <Suspense>
      <SegmentsBackdrop />
      <SegmentSheet mode="page" />
    </Suspense>
  );
}
