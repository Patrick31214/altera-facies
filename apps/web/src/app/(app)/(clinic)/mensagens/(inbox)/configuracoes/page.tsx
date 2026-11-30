import { Suspense } from 'react';
import { InboxEmpty } from '@/features/messaging/InboxEmpty';
import { SettingsOverlay } from '@/features/messaging/SettingsOverlay';

/** Opened directly: the inbox with the settings sheet over it. */
export default function SettingsPage() {
  return (
    <Suspense>
      <InboxEmpty />
      <SettingsOverlay mode="page" />
    </Suspense>
  );
}
