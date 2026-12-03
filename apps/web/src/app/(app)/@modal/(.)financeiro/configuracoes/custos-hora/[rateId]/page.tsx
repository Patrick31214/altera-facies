import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { RateSheet } from '@/features/finance/RateSheet';
import { UUID } from '@/features/finance/types';

export default async function InterceptedRateSheet({ params }: PageProps<'/financeiro/configuracoes/custos-hora/[rateId]'>) {
  const { rateId } = await params;
  if (!UUID.test(rateId)) notFound();
  return (
    <Suspense>
      <RateSheet mode="intercepted" rateId={rateId} />
    </Suspense>
  );
}
