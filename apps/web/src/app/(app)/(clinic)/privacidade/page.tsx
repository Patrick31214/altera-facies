import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PrivacyQueue } from '@/features/lgpd/PrivacyQueue';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('lgpd.title') };
}

/** Privacy requests (LGPD): the queue of data copies, corrections and deletions, with deadlines. */
export default function PrivacyPage() {
  return (
    <Suspense>
      <PrivacyQueue />
    </Suspense>
  );
}
