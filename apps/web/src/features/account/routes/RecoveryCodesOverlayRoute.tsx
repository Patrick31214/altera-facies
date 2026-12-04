import 'server-only';
import { load, serverApi } from '@/lib/api/server';
import { RecoveryCodesOverlay } from '../RecoveryCodesOverlay';
import type { Mode } from './shared';

export async function RecoveryCodesOverlayRoute({ mode }: { mode: Mode }) {
  const api = await serverApi();
  const security = await load(api.GET('/account/security'));
  if (!security) return null;
  return <RecoveryCodesOverlay mode={mode} remaining={security.recoveryCodes.remaining} />;
}
