import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LazyReceivablesView } from '@/features/finance/lazy';
import { ResolveModal } from '@/features/finance/ResolveModal';
import { UUID } from '@/features/finance/types';

/** "Dar baixa" opened directly: the receivables with the modal over them. */
export default async function ResolveModalPage({ params }: PageProps<'/financeiro/recebiveis/[chargeId]/baixa'>) {
  const { chargeId } = await params;
  if (!UUID.test(chargeId)) notFound();
  return (
    <Suspense>
      <LazyReceivablesView />
      <ResolveModal mode="page" chargeId={chargeId} />
    </Suspense>
  );
}
