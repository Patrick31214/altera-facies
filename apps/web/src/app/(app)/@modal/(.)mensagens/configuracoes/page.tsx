import { Suspense } from 'react';
import { SettingsOverlay } from '@/features/messaging/SettingsOverlay';

export default function Page() {
  return (
    <Suspense>
      <SettingsOverlay mode="intercepted" />
    </Suspense>
  );
}
