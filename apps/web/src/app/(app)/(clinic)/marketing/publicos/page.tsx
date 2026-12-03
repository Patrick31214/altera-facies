import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SegmentsList } from '@/features/marketing/SegmentsList';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('marketing.segments.title') };
}

export default function SegmentsPage() {
  return (
    <Suspense>
      <SegmentsList />
    </Suspense>
  );
}
