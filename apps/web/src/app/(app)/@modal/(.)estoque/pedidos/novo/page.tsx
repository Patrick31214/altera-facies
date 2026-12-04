import { Suspense } from 'react';
import { OrderSheet } from '@/features/stock/OrderSheet';

export default function Page() {
  return (
    <Suspense>
      <OrderSheet mode="intercepted" />
    </Suspense>
  );
}
