'use client';

import { lazyView } from '@/lib/lazy';

/** The view under an overlay opened by direct load: server-rendered, hydrated after the overlay. */
export const DeskViewDeferred = lazyView(() => import('./DeskView').then((m) => m.DeskView));
