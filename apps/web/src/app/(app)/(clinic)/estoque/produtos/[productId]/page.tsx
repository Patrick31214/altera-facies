import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ProductSheet } from '@/features/stock/ProductSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { UUID } from '@/features/stock/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.product.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default async function ProdutosProductidPage({ params }: PageProps<'/estoque/produtos/[productId]'>) {
  const { productId } = await params;
  if (!UUID.test(productId)) notFound();
  return (
    <Suspense>
      <StockBackdrop />
      <ProductSheet mode="page" productId={productId} />
    </Suspense>
  );
}
