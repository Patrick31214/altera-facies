'use client';

import { lazyView } from '@/lib/lazy';

/** Screen 15 under an overlay opened by direct load: server-rendered, hydrated after the overlay. */
export const PlansViewDeferred = lazyView(() => import('./PlansView').then((m) => m.PlansView));
