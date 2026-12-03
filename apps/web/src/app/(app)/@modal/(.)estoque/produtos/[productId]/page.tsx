import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ProductSheet } from '@/features/stock/ProductSheet';
import { UUID } from '@/features/stock/types';

export default async function Page({ params }: PageProps<'/estoque/produtos/[productId]'>) {
  const { productId } = await params;
  if (!UUID.test(productId)) notFound();
  return (
    <Suspense>
      <ProductSheet mode="intercepted" productId={productId} />
    </Suspense>
  );
}
