import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { UsagePriceOverlay } from '../SpendOverlays';

export async function UsagePriceOverlayLoader({ mode, meterKey }: { mode: 'intercepted' | 'page'; meterKey: string }) {
  const api = await serverApi();
  const prices = await load(api.GET('/founder/usage-prices'));
  const meter = prices?.meters.find((m) => m.key === decodeURIComponent(meterKey));
  if (!meter) notFound();
  return <UsagePriceOverlay key={meter.key} mode={mode} meter={meter} />;
}
