import { Suspense } from 'react';
import { PrivacySettingsSheet } from '@/features/lgpd/PrivacySettingsSheet';

export default function Page() {
  return (
    <Suspense>
      <PrivacySettingsSheet mode="intercepted" />
    </Suspense>
  );
}
