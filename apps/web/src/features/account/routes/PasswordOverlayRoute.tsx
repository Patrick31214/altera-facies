import 'server-only';
import { requireSession } from '@/lib/api/server';
import { PasswordOverlay } from '../PasswordOverlay';
import type { Mode } from './shared';

export async function PasswordOverlayRoute({ mode }: { mode: Mode }) {
  await requireSession();
  return <PasswordOverlay mode={mode} />;
}
