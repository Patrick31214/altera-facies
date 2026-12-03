import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ExpensesView } from '@/features/finance/ExpensesView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.expenses') };
}

/** The clinic's expenses. */
export default function FinanceExpensesPage() {
  return (
    <Suspense>
      <ExpensesView />
    </Suspense>
  );
}
