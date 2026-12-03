'use client';

import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import { parseFace3dEvent, type Face3dEvent } from './face3dEvents';

export type { Face3dEvent };

/** Subscribes to `clinic:<org>:<clinic>:face3d` while mounted (nothing without a selected unit). */
export function useFace3dEvents(handler: (event: Face3dEvent) => void): void {
  const { selection } = useApp();
  const channel = selection.orgId && selection.clinicId ? `clinic:${selection.orgId}:${selection.clinicId}:face3d` : null;
  useChannel(channel, (e) => {
    const parsed = parseFace3dEvent(e);
    if (parsed) handler(parsed);
  });
}
