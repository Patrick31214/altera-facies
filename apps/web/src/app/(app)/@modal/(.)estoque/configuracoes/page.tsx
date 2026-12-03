import { Suspense } from 'react';
import { SettingsSheet } from '@/features/stock/SettingsSheet';

export default function Page() {
  return (
    <Suspense>
      <SettingsSheet mode="intercepted" />
    </Suspense>
  );
}
