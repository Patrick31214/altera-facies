import { SpendLimitOverlayLoader } from '@/features/founder/spend/SpendScreen/SpendLimitOverlayLoader';
import { limitPrefillOf } from '@/features/founder/spend/SpendScreen/limitPrefillOf';

export default async function InterceptedNewSpendLimit({ searchParams }: PageProps<'/founder/gastos/limites/novo'>) {
  return <SpendLimitOverlayLoader mode="intercepted" prefill={limitPrefillOf(await searchParams)} />;
}
