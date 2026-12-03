import { Suspense } from 'react';
import { LazyExpensesView } from '@/features/finance/lazy';
import { ExpenseSheet } from '@/features/finance/ExpenseSheet';

/** A new expense opened directly: the expenses with the sheet over them. */
export default function ExpenseSheetPage() {
  return (
    <Suspense>
      <LazyExpensesView />
      <ExpenseSheet mode="page" expenseId={null} />
    </Suspense>
  );
}
