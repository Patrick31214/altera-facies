import 'server-only';
import { load, serverApi } from '@/lib/api/server';
import { AuthenticatorOverlay } from '../AuthenticatorOverlay';
import { type Mode } from './shared';

export async function AuthenticatorOverlayRoute({ mode }: { mode: Mode }) {
  const api = await serverApi();
  const security = await load(api.GET('/account/security'));
  if (!security) return null;
  return <AuthenticatorOverlay mode={mode} hasTotp={security.totp !== null} />;
}
