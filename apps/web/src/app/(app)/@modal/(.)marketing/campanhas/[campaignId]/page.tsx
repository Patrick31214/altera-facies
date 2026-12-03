import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { CampaignSheet } from '@/features/marketing/CampaignSheet';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/marketing/campanhas/[campaignId]'>) {
  const { campaignId } = await params;
  if (!UUID.test(campaignId)) notFound();
  return (
    <Suspense>
      <CampaignSheet mode="intercepted" campaignId={campaignId} />
    </Suspense>
  );
}
