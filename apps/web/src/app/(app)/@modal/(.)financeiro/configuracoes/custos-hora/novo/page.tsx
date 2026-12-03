import { Suspense } from 'react';
import { RateSheet } from '@/features/finance/RateSheet';

export default function InterceptedRateSheet() {
  return (
    <Suspense>
      <RateSheet mode="intercepted" rateId={null} />
    </Suspense>
  );
}
