import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PricingView } from '@/features/finance/PricingView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.pricing') };
}

/** Smart Pricing: suggested prices a person confirms. */
export default function FinancePricingPage() {
  return (
    <Suspense>
      <PricingView />
    </Suspense>
  );
}
