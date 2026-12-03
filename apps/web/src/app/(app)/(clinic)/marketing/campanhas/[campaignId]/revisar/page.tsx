import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { CampaignsBackdrop } from '@/features/marketing/Backdrops';
import { ReviewModal } from '@/features/marketing/ReviewModal';
import { UUID } from '@/features/messaging/types';

/** Opened directly (a shared link, a notification): the page with the overlay over it. */
export default async function Page({ params }: PageProps<'/marketing/campanhas/[campaignId]/revisar'>) {
  const { campaignId } = await params;
  if (!UUID.test(campaignId)) notFound();
  return (
    <Suspense>
      <CampaignsBackdrop />
      <ReviewModal mode="page" campaignId={campaignId} />
    </Suspense>
  );
}
