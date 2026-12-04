import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrderSheet } from '@/features/stock/OrderSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.order.newTitle') };
}

/** Opened directly: /estoque with the sheet over it. */
export default function PedidosNovoPage() {
  return (
    <Suspense>
      <StockBackdrop />
      <OrderSheet mode="page" />
    </Suspense>
  );
}
