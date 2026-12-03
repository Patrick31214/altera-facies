'use client';

import { lazyView } from '@/lib/lazy';

/**
 * The agenda board under an overlay opened by direct load (link, reload, notification): still
 * server-rendered, but its code hydrates after the overlay's, so the sheet the person came for is
 * interactive first.
 */
export const AgendaBoardDeferred = lazyView(() => import('./AgendaBoard').then((m) => m.AgendaBoard));
