'use client';

import { clientOnly } from '@/lib/lazy';

/** The gallery renders every component: loaded on demand so this development page stays in budget. */
export const GalleryLoader = clientOnly(() => import('@af/ui/gallery').then((m) => m.Gallery));
