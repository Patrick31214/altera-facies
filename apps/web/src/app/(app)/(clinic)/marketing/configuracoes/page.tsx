import { Suspense } from 'react';
import { MarketingBackdrop } from '@/features/marketing/Backdrops';
import { SettingsSheet } from '@/features/marketing/SettingsSheet';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default function Page() {
  return (
    <Suspense>
      <MarketingBackdrop />
      <SettingsSheet mode="page" />
    </Suspense>
  );
}
