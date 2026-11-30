import type { Metadata } from 'next';
import { Suspense } from 'react';
import { UnroutedView } from '@/features/messaging/UnroutedView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messaging.unrouted.title') };
}

export default function UnroutedPage() {
  return (
    <Suspense>
      <UnroutedView />
    </Suspense>
  );
}
