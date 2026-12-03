import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SuggestionSheet } from '@/features/stock/SuggestionSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { UUID } from '@/features/stock/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.suggestion.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default async function SugestoesSuggestionidPage({
  params,
}: PageProps<'/estoque/sugestoes/[suggestionId]'>) {
  const { suggestionId } = await params;
  if (!UUID.test(suggestionId)) notFound();
  return (
    <Suspense>
      <StockBackdrop />
      <SuggestionSheet mode="page" suggestionId={suggestionId} />
    </Suspense>
  );
}
