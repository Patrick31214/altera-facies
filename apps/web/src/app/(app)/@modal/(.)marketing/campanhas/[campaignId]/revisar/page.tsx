import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ReviewModal } from '@/features/marketing/ReviewModal';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/marketing/campanhas/[campaignId]/revisar'>) {
  const { campaignId } = await params;
  if (!UUID.test(campaignId)) notFound();
  return (
    <Suspense>
      <ReviewModal mode="intercepted" campaignId={campaignId} />
    </Suspense>
  );
}
