import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SupplierSheet } from '@/features/stock/SupplierSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.supplier.newTitle') };
}

/** Opened directly: /estoque with the sheet over it. */
export default function FornecedoresNovoPage() {
  return (
    <Suspense>
      <StockBackdrop />
      <SupplierSheet mode="page" />
    </Suspense>
  );
}
