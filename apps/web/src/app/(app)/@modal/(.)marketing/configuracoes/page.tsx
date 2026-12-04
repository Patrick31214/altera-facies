import { Suspense } from 'react';
import { SettingsSheet } from '@/features/marketing/SettingsSheet';

export default function Page() {
  return (
    <Suspense>
      <SettingsSheet mode="intercepted" />
    </Suspense>
  );
}
