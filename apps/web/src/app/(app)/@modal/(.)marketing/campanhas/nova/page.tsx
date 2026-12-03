import { Suspense } from 'react';
import { NewCampaignSheet } from '@/features/marketing/NewCampaignSheet';

export default function Page() {
  return (
    <Suspense>
      <NewCampaignSheet mode="intercepted" />
    </Suspense>
  );
}
