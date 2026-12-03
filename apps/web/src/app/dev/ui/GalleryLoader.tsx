'use client';

import dynamic from 'next/dynamic';

/** The gallery renders every component: loaded on demand so this development page stays in budget. */
export const GalleryLoader = dynamic(() => import('@af/ui/gallery').then((m) => m.Gallery), { ssr: false });
