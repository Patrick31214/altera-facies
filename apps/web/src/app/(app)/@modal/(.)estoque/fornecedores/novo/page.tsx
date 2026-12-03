import { Suspense } from 'react';
import { SupplierSheet } from '@/features/stock/SupplierSheet';

export default function Page() {
  return (
    <Suspense>
      <SupplierSheet mode="intercepted" />
    </Suspense>
  );
}
