import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CareDashboard } from '@/features/care/CareDashboard';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('care.title') };
}

export default function CarePage() {
  return (
    <Suspense>
      <CareDashboard />
    </Suspense>
  );
}
