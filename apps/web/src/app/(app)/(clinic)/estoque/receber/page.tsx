import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ReceiveSheet } from '@/features/stock/ReceiveSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.receive.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default function ReceberPage() {
  return (
    <Suspense>
      <StockBackdrop />
      <ReceiveSheet mode="page" />
    </Suspense>
  );
}
