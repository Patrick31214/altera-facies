import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SuggestionSheet } from '@/features/finance/SuggestionSheet';
import { UUID } from '@/features/finance/types';

export default async function InterceptedSuggestionSheet({ params }: PageProps<'/financeiro/precos/[suggestionId]'>) {
  const { suggestionId } = await params;
  if (!UUID.test(suggestionId)) notFound();
  return (
    <Suspense>
      <SuggestionSheet mode="intercepted" suggestionId={suggestionId} />
    </Suspense>
  );
}
