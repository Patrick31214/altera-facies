'use client';

import { ComingSoon } from '@af/ui';
import { RouteModal } from './overlay/RouteOverlay';
import { useT } from '@/lib/app-context';

export function CopilotOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const t = useT();
  return (
    <RouteModal mode={mode} parentHref="/inicio" title={t('copilot.title')}>
      <ComingSoon variant="card" description={t('copilot.body')} />
    </RouteModal>
  );
}
