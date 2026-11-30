import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { CareDashboard } from '@/features/care/CareDashboard';
import { PlanSheet } from '@/features/care/PlanSheet';
import { UUID } from '@/features/messaging/types';

/** Opened directly (a notification, the briefing): the dashboard with the follow-up over it. */
export default async function PlanPage({ params }: PageProps<'/cuidados/[planId]'>) {
  const { planId } = await params;
  if (!UUID.test(planId)) notFound();
  return (
    <Suspense>
      <CareDashboard />
      <PlanSheet mode="page" planId={planId} />
    </Suspense>
  );
}
