import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SettingsSheet } from '@/features/stock/SettingsSheet';
import { StockBackdrop } from '@/features/stock/StockBackdrop';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.settings.title') };
}

/** Opened directly: /estoque with the sheet over it. */
export default function ConfiguracoesPage() {
  return (
    <Suspense>
      <StockBackdrop />
      <SettingsSheet mode="page" />
    </Suspense>
  );
}
