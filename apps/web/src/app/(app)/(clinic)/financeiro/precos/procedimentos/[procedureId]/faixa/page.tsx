import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LazyPricingView } from '@/features/finance/lazy';
import { BandSheet } from '@/features/finance/BandSheet';
import { UUID } from '@/features/finance/types';

/** The pricing frame of a procedure opened directly: Smart Pricing with the sheet over it. */
export default async function BandSheetPage({ params }: PageProps<'/financeiro/precos/procedimentos/[procedureId]/faixa'>) {
  const { procedureId } = await params;
  if (!UUID.test(procedureId)) notFound();
  return (
    <Suspense>
      <LazyPricingView />
      <BandSheet mode="page" procedureId={procedureId} />
    </Suspense>
  );
}
