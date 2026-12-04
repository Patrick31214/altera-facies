import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ProductSheet } from '@/features/stock/ProductSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.product.newTitle') };
}

/** Opened directly: /estoque with the sheet over it. */
export default function ProdutosNovoPage() {
  return (
    <Suspense>
      <StockBackdrop />
      <ProductSheet mode="page" />
    </Suspense>
  );
}
