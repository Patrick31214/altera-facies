'use client';

import { LockSimple, MagnifyingGlass } from '@phosphor-icons/react';
import { EmptyState, Icon } from '@af/ui';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useT } from '@/lib/app-context';

/** An overlay the person cannot open here (no permission, or the record does not exist in this space). */
export function OverlayDenied({
  mode,
  parentHref,
  reason,
}: {
  mode: 'intercepted' | 'page';
  parentHref: string;
  reason: 'denied' | 'not_found';
}) {
  const t = useT();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentHref}
      title={reason === 'denied' ? t('team.deniedTitle') : t('team.notFoundTitle')}
    >
      <EmptyState
        icon={<Icon icon={reason === 'denied' ? LockSimple : MagnifyingGlass} />}
        title={reason === 'denied' ? t('team.deniedOverlay') : t('team.notFoundTitle')}
        description={reason === 'denied' ? t('team.deniedBody') : t('team.notFoundBody')}
      />
    </RouteSheet>
  );
}
