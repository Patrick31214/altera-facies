import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { PartnerOverlay } from '../PartnerOverlays';
import type { PartnerKind } from '../shared';
import { UUID, activeRules } from './shared';

export async function PartnerLoader({ mode, partnerId }: { mode: 'intercepted' | 'page'; kind: PartnerKind; partnerId: string }) {
  if (!UUID.test(partnerId)) notFound();
  const api = await serverApi();
  const [data, rules] = await Promise.all([load(api.GET('/founder/partners/{partnerId}', { params: { path: { partnerId } } })), activeRules()]);
  if (!data) notFound();
  return <PartnerOverlay key={partnerId} mode={mode} kind={data.kind} data={data} rules={rules} />;
}
