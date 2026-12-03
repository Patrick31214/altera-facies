import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LazyExpensesView } from '@/features/finance/lazy';
import { ExpenseSheet } from '@/features/finance/ExpenseSheet';
import { UUID } from '@/features/finance/types';

/** One expense opened directly: the expenses with the sheet over them. */
export default async function ExpenseSheetPage({ params }: PageProps<'/financeiro/despesas/[expenseId]'>) {
  const { expenseId } = await params;
  if (!UUID.test(expenseId)) notFound();
  return (
    <Suspense>
      <LazyExpensesView />
      <ExpenseSheet mode="page" expenseId={expenseId} />
    </Suspense>
  );
}
