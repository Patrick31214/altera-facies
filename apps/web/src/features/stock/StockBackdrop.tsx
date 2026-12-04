'use client';

import { lazyView } from '@/lib/lazy';

/** /estoque under an overlay opened directly: its code loads after the overlay's. */
export const StockBackdrop = lazyView(() => import('./StockHome').then((m) => m.StockHome));
