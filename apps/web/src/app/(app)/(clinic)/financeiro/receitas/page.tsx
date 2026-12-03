import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RevenueView } from '@/features/finance/RevenueView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.revenue') };
}

/** Revenue of the period by unit, professional and procedure. */
export default function FinanceRevenuePage() {
  return (
    <Suspense>
      <RevenueView />
    </Suspense>
  );
}
