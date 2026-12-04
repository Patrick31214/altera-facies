import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CampaignsList } from '@/features/marketing/CampaignsList';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('marketing.campaigns.title') };
}

export default function CampaignsPage() {
  return (
    <Suspense>
      <CampaignsList />
    </Suspense>
  );
}
