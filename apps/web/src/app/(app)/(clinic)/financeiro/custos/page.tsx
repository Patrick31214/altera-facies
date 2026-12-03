import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CostsView } from '@/features/finance/CostsView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.costs') };
}

/** Cost per procedure (lots and time) and margins. */
export default function FinanceCostsPage() {
  return (
    <Suspense>
      <CostsView />
    </Suspense>
  );
}
