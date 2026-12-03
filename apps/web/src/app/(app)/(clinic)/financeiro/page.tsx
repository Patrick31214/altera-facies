import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OverviewView } from '@/features/finance/OverviewView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.title') };
}

/** Finance AI: the indicators of the period and the findings that point to where to act. */
export default function FinanceOverviewPage() {
  return (
    <Suspense>
      <OverviewView />
    </Suspense>
  );
}
