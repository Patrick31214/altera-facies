import { Suspense } from 'react';
import { ReceiveSheet } from '@/features/stock/ReceiveSheet';

export default function Page() {
  return (
    <Suspense>
      <ReceiveSheet mode="intercepted" />
    </Suspense>
  );
}
