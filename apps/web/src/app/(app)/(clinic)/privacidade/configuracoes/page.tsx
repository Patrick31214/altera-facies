import { Suspense } from 'react';
import { PrivacyQueue } from '@/features/lgpd/PrivacyQueue';
import { PrivacySettingsSheet } from '@/features/lgpd/PrivacySettingsSheet';

/** Opened directly: the queue with the privacy settings over it. */
export default function Page() {
  return (
    <Suspense>
      <PrivacyQueue />
      <PrivacySettingsSheet mode="page" />
    </Suspense>
  );
}
