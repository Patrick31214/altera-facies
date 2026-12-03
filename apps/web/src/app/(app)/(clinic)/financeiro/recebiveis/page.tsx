import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ReceivablesView } from '@/features/finance/ReceivablesView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.receivables') };
}

/** Receivables by age. */
export default function FinanceReceivablesPage() {
  return (
    <Suspense>
      <ReceivablesView />
    </Suspense>
  );
}
