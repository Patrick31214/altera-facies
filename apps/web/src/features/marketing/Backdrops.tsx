'use client';

import { lazyView } from '@/lib/lazy';

/** The page under an overlay opened directly (a shared link, a notification): its code loads after the overlay's. */
export const MarketingBackdrop = lazyView(() => import('./MarketingHome').then((m) => m.MarketingHome));
export const CampaignsBackdrop = lazyView(() => import('./CampaignsList').then((m) => m.CampaignsList));
export const SegmentsBackdrop = lazyView(() => import('./SegmentsList').then((m) => m.SegmentsList));
