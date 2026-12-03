import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { RulesOverlay } from '../PartnerOverlays';
import type { PartnerKind } from '../shared';
import { activeRules } from './shared';

export async function RulesLoader({ mode, kind }: { mode: 'intercepted' | 'page'; kind: PartnerKind }) {
  const api = await serverApi();
  const [rules, program] = await Promise.all([activeRules(), load(api.GET('/founder/partners/program'))]);
  if (!program) notFound();
  return <RulesOverlay mode={mode} kind={kind} rules={rules} program={program} />;
}
