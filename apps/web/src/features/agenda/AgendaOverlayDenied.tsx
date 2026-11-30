'use client';

import { LockSimple, MagnifyingGlass } from '@phosphor-icons/react';
import { EmptyState, Icon } from '@af/ui';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useT } from '@/lib/app-context';

/** An agenda overlay the person cannot open (no permission here, or the record does not exist). */
export function AgendaOverlayDenied({ mode, parentHref, reason }: { mode: 'intercepted' | 'page'; parentHref: string; reason: 'denied' | 'not_found' }) {
  const t = useT();
  return (
    <RouteSheet mode={mode} parentHref={parentHref} title={reason === 'denied' ? t('agenda.denied') : t('agenda.notFound')}>
      <EmptyState
        icon={<Icon icon={reason === 'denied' ? LockSimple : MagnifyingGlass} />}
        title={reason === 'denied' ? t('agenda.denied') : t('agenda.notFound')}
        description={reason === 'denied' ? t('agenda.deniedBody') : t('agenda.notFoundBody')}
      />
    </RouteSheet>
  );
}
