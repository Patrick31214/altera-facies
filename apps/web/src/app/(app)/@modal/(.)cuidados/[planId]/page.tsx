import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PlanSheet } from '@/features/care/PlanSheet';
import { UUID } from '@/features/messaging/types';

export default async function Page({ params }: PageProps<'/cuidados/[planId]'>) {
  const { planId } = await params;
  if (!UUID.test(planId)) notFound();
  return (
    <Suspense>
      <PlanSheet mode="intercepted" planId={planId} />
    </Suspense>
  );
}
