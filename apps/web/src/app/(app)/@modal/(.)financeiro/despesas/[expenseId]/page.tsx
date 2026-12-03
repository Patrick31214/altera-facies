import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ExpenseSheet } from '@/features/finance/ExpenseSheet';
import { UUID } from '@/features/finance/types';

export default async function InterceptedExpenseSheet({ params }: PageProps<'/financeiro/despesas/[expenseId]'>) {
  const { expenseId } = await params;
  if (!UUID.test(expenseId)) notFound();
  return (
    <Suspense>
      <ExpenseSheet mode="intercepted" expenseId={expenseId} />
    </Suspense>
  );
}
