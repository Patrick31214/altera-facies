import type { Metadata } from 'next';
import { Suspense } from 'react';
import { BeautyPlansPage } from '@/features/beautyplan/BeautyPlansPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('beautyPlan.module.title') };
}

export default function BeautyPlansRoute() {
  return (
    <Suspense>
      <BeautyPlansPage />
    </Suspense>
  );
}
