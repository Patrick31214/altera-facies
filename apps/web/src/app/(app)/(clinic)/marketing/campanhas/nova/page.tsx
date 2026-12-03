import { Suspense } from 'react';
import { CampaignsBackdrop } from '@/features/marketing/Backdrops';
import { NewCampaignSheet } from '@/features/marketing/NewCampaignSheet';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default function Page() {
  return (
    <Suspense>
      <CampaignsBackdrop />
      <NewCampaignSheet mode="page" />
    </Suspense>
  );
}
