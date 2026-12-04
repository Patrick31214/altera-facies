import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SupplierSheet } from '@/features/stock/SupplierSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { UUID } from '@/features/stock/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.supplier.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default async function FornecedoresSupplieridPage({
  params,
}: PageProps<'/estoque/fornecedores/[supplierId]'>) {
  const { supplierId } = await params;
  if (!UUID.test(supplierId)) notFound();
  return (
    <Suspense>
      <StockBackdrop />
      <SupplierSheet mode="page" supplierId={supplierId} />
    </Suspense>
  );
}
