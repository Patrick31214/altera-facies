import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { SupplierSheet } from '@/features/stock/SupplierSheet';
import { UUID } from '@/features/stock/types';

export default async function Page({ params }: PageProps<'/estoque/fornecedores/[supplierId]'>) {
  const { supplierId } = await params;
  if (!UUID.test(supplierId)) notFound();
  return (
    <Suspense>
      <SupplierSheet mode="intercepted" supplierId={supplierId} />
    </Suspense>
  );
}
