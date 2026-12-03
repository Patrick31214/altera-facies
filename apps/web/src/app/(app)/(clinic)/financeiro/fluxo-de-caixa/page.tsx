import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CashFlowView } from '@/features/finance/CashFlowView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.cashflow') };
}

/** Cash in and out, realised and expected. */
export default function FinanceCashFlowPage() {
  return (
    <Suspense>
      <CashFlowView />
    </Suspense>
  );
}
