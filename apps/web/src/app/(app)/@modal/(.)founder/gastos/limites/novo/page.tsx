import { SpendLimitOverlayLoader, limitPrefillOf } from '@/features/founder/spend/SpendScreen';

export default async function InterceptedNewSpendLimit({ searchParams }: PageProps<'/founder/gastos/limites/novo'>) {
  return <SpendLimitOverlayLoader mode="intercepted" prefill={limitPrefillOf(await searchParams)} />;
}
