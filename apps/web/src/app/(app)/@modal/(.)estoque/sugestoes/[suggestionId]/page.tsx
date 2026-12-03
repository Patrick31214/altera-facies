import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SuggestionSheet } from '@/features/stock/SuggestionSheet';
import { UUID } from '@/features/stock/types';

export default async function Page({ params }: PageProps<'/estoque/sugestoes/[suggestionId]'>) {
  const { suggestionId } = await params;
  if (!UUID.test(suggestionId)) notFound();
  return (
    <Suspense>
      <SuggestionSheet mode="intercepted" suggestionId={suggestionId} />
    </Suspense>
  );
}
