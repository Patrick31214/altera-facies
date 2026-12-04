import { Suspense } from 'react';
import { SettingsSheet } from '@/features/beautyplan/SettingsSheet';

export default function Page() {
  return (
    <Suspense>
      <SettingsSheet mode="intercepted" />
    </Suspense>
  );
}
