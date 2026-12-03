import { Suspense } from 'react';
import { LazySettingsView } from '@/features/finance/lazy';
import { RateSheet } from '@/features/finance/RateSheet';

/** A new hourly cost opened directly: the settings with the sheet over them. */
export default function RateSheetPage() {
  return (
    <Suspense>
      <LazySettingsView />
      <RateSheet mode="page" rateId={null} />
    </Suspense>
  );
}
