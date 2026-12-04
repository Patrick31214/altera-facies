import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { BandSheet } from '@/features/finance/BandSheet';
import { UUID } from '@/features/finance/types';

export default async function InterceptedBandSheet({ params }: PageProps<'/financeiro/precos/procedimentos/[procedureId]/faixa'>) {
  const { procedureId } = await params;
  if (!UUID.test(procedureId)) notFound();
  return (
    <Suspense>
      <BandSheet mode="intercepted" procedureId={procedureId} />
    </Suspense>
  );
}
