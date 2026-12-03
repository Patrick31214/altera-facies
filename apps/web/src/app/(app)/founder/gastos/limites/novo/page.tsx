import { SpendLimitOverlayLoader } from '@/features/founder/spend/SpendScreen/SpendLimitOverlayLoader';
import { SpendScreen } from '@/features/founder/spend/SpendScreen/SpendScreen';
import { limitPrefillOf } from '@/features/founder/spend/SpendScreen/limitPrefillOf';

/** "Novo limite" opened directly: the spend page with the overlay over it. */
export default async function NewSpendLimitPage({ searchParams }: PageProps<'/founder/gastos/limites/novo'>) {
  const prefill = limitPrefillOf(await searchParams);
  return (
    <>
      <SpendScreen />
      <SpendLimitOverlayLoader mode="page" prefill={prefill} />
    </>
  );
}
