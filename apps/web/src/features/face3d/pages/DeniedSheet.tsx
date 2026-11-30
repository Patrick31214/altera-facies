'use client';

import { EmptyState, Icon } from '@af/ui';
import { LockSimple, MagnifyingGlass } from '@phosphor-icons/react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useT } from '@/lib/app-context';

/** An overlay of the 3D pages that cannot open here (no permission, or the patient does not exist here). */
export function DeniedSheet({ parentHref, reason }: { parentHref: string; reason: 'denied' | 'not_found' }) {
  const t = useT();
  const title = reason === 'denied' ? t('face3dPages.state.deniedTitle') : t('face3dPages.state.notFoundTitle');
  return (
    <RouteSheet mode="intercepted" parentHref={parentHref} title={title}>
      <EmptyState
        icon={<Icon icon={reason === 'denied' ? LockSimple : MagnifyingGlass} />}
        title={title}
        description={reason === 'denied' ? t('face3dPages.state.deniedBody') : t('face3dPages.state.notFoundBody')}
      />
    </RouteSheet>
  );
}
