import { Suspense } from 'react';
import { ExpenseSheet } from '@/features/finance/ExpenseSheet';

export default function InterceptedExpenseSheet() {
  return (
    <Suspense>
      <ExpenseSheet mode="intercepted" expenseId={null} />
    </Suspense>
  );
}
