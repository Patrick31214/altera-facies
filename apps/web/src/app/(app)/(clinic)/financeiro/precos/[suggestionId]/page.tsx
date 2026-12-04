import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LazyPricingView } from '@/features/finance/lazy';
import { SuggestionSheet } from '@/features/finance/SuggestionSheet';
import { UUID } from '@/features/finance/types';

/** A price suggestion opened directly (an insight, a notification): Smart Pricing with the sheet over it. */
export default async function SuggestionSheetPage({ params }: PageProps<'/financeiro/precos/[suggestionId]'>) {
  const { suggestionId } = await params;
  if (!UUID.test(suggestionId)) notFound();
  return (
    <Suspense>
      <LazyPricingView />
      <SuggestionSheet mode="page" suggestionId={suggestionId} />
    </Suspense>
  );
}
