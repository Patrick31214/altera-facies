import type { Metadata } from 'next';
import { Suspense } from 'react';
import { StockHome } from '@/features/stock/StockHome';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.title') };
}

/** Smart Stock & Purchase: lots, expiry, hyaluronidase always tracked. */
export default function StockPage() {
  return (
    <Suspense>
      <StockHome />
    </Suspense>
  );
}
