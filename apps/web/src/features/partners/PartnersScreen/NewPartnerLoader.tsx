import { NewPartnerOverlay } from '../NewPartnerOverlay';
import type { PartnerKind } from '../shared';
import { activeRules } from './shared';

export async function NewPartnerLoader({ mode, kind }: { mode: 'intercepted' | 'page'; kind: PartnerKind }) {
  return <NewPartnerOverlay mode={mode} kind={kind} rules={await activeRules()} />;
}
