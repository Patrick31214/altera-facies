import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ResolveModal } from '@/features/finance/ResolveModal';
import { UUID } from '@/features/finance/types';

export default async function InterceptedResolveModal({ params }: PageProps<'/financeiro/recebiveis/[chargeId]/baixa'>) {
  const { chargeId } = await params;
  if (!UUID.test(chargeId)) notFound();
  return (
    <Suspense>
      <ResolveModal mode="intercepted" chargeId={chargeId} />
    </Suspense>
  );
}
