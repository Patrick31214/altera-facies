import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LazySettingsView } from '@/features/finance/lazy';
import { RateSheet } from '@/features/finance/RateSheet';
import { UUID } from '@/features/finance/types';

/** One hourly cost opened directly: the settings with the sheet over them. */
export default async function RateSheetPage({ params }: PageProps<'/financeiro/configuracoes/custos-hora/[rateId]'>) {
  const { rateId } = await params;
  if (!UUID.test(rateId)) notFound();
  return (
    <Suspense>
      <LazySettingsView />
      <RateSheet mode="page" rateId={rateId} />
    </Suspense>
  );
}
