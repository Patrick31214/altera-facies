import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SegmentSheet } from '@/features/marketing/SegmentSheet';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/marketing/publicos/[segmentId]'>) {
  const { segmentId } = await params;
  if (!UUID.test(segmentId)) notFound();
  return (
    <Suspense>
      <SegmentSheet mode="intercepted" segmentId={segmentId} />
    </Suspense>
  );
}
