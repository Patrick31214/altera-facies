import { Suspense } from 'react';
import { SegmentSheet } from '@/features/marketing/SegmentSheet';

export default function Page() {
  return (
    <Suspense>
      <SegmentSheet mode="intercepted" />
    </Suspense>
  );
}
