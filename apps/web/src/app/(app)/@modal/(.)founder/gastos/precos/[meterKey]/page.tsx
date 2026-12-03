import { UsagePriceOverlayLoader } from '@/features/founder/spend/SpendScreen/UsagePriceOverlayLoader';

export default async function InterceptedUsagePrice({ params }: PageProps<'/founder/gastos/precos/[meterKey]'>) {
  const { meterKey } = await params;
  return <UsagePriceOverlayLoader mode="intercepted" meterKey={meterKey} />;
}
