import { Suspense } from 'react';
import { ProductSheet } from '@/features/stock/ProductSheet';

export default function Page() {
  return (
    <Suspense>
      <ProductSheet mode="intercepted" />
    </Suspense>
  );
}
