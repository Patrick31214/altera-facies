'use client';

import { lazyView } from '@/lib/lazy';

/** The templates page under a template sheet opened directly: its code loads after the sheet's. */
export const TemplatesBackdrop = lazyView(() => import('./TemplatesPage').then((m) => m.TemplatesPage));
