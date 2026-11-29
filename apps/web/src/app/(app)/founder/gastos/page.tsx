import type { Metadata } from 'next';
import { SpendScreen, spendFiltersOf } from '@/features/founder/spend/SpendScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.spend.title') };
}

/** AI and messaging spend: kill switch, prices, limits and the ledger (filters live in the URL). */
export default async function FounderSpendPage({ searchParams }: PageProps<'/founder/gastos'>) {
  return <SpendScreen {...spendFiltersOf(await searchParams)} />;
}
