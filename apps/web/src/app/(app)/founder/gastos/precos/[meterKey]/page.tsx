import { SpendScreen } from '@/features/founder/spend/SpendScreen/SpendScreen';
import { UsagePriceOverlayLoader } from '@/features/founder/spend/SpendScreen/UsagePriceOverlayLoader';

/** A meter's price opened directly: the spend page with the overlay over it. */
export default async function UsagePricePage({ params }: PageProps<'/founder/gastos/precos/[meterKey]'>) {
  const { meterKey } = await params;
  return (
    <>
      <SpendScreen />
      <UsagePriceOverlayLoader mode="page" meterKey={meterKey} />
    </>
  );
}
