import 'server-only';
import { headers } from 'next/headers';
import { requireSession } from '@/lib/api/server';
import { PasskeyAddOverlay } from '../PasskeyAddOverlay';
import type { Mode } from './shared';

export async function PasskeyAddOverlayRoute({ mode }: { mode: Mode }) {
  await requireSession();
  const ua = (await headers()).get('user-agent') ?? '';
  return <PasskeyAddOverlay mode={mode} userAgent={ua} />;
}
