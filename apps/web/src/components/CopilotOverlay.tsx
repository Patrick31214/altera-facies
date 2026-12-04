'use client';

import { RouteSheet } from './overlay/RouteOverlay';
import { useT } from '@/lib/app-context';
import { Copilot } from '@/features/platform/Copilot';

/** Build 2: the Copilot (screen 13) opens over the page you are on. */
export function CopilotOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const t = useT();
  return (
    <RouteSheet mode={mode} parentHref="/inicio" title={t('platform.copilot.title')} size="lg">
      <Copilot />
    </RouteSheet>
  );
}
