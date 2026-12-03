import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LotSheet } from '@/features/stock/LotSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { UUID } from '@/features/stock/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.lot.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default async function LotesLotidPage({ params }: PageProps<'/estoque/lotes/[lotId]'>) {
  const { lotId } = await params;
  if (!UUID.test(lotId)) notFound();
  return (
    <Suspense>
      <StockBackdrop />
      <LotSheet mode="page" lotId={lotId} />
    </Suspense>
  );
}
