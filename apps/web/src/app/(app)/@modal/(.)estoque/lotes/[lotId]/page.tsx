import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LotSheet } from '@/features/stock/LotSheet';
import { UUID } from '@/features/stock/types';

export default async function Page({ params }: PageProps<'/estoque/lotes/[lotId]'>) {
  const { lotId } = await params;
  if (!UUID.test(lotId)) notFound();
  return (
    <Suspense>
      <LotSheet mode="intercepted" lotId={lotId} />
    </Suspense>
  );
}
