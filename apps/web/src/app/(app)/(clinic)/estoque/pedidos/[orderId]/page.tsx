import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { OrderSheet } from '@/features/stock/OrderSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { UUID } from '@/features/stock/types';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.order.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default async function PedidosOrderidPage({ params }: PageProps<'/estoque/pedidos/[orderId]'>) {
  const { orderId } = await params;
  if (!UUID.test(orderId)) notFound();
  return (
    <Suspense>
      <StockBackdrop />
      <OrderSheet mode="page" orderId={orderId} />
    </Suspense>
  );
}
