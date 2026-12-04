import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { OrderSheet } from '@/features/stock/OrderSheet';
import { UUID } from '@/features/stock/types';

export default async function Page({ params }: PageProps<'/estoque/pedidos/[orderId]'>) {
  const { orderId } = await params;
  if (!UUID.test(orderId)) notFound();
  return (
    <Suspense>
      <OrderSheet mode="intercepted" orderId={orderId} />
    </Suspense>
  );
}
