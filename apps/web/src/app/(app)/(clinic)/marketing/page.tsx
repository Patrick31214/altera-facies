import type { Metadata } from 'next';
import { Suspense } from 'react';
import { MarketingHome } from '@/features/marketing/MarketingHome';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('marketing.title') };
}

/** Business AI: the insights of the unit, the AI explanation on request and the latest campaigns. */
export default function MarketingPage() {
  return (
    <Suspense>
      <MarketingHome />
    </Suspense>
  );
}
