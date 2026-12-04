'use client';

import { lazyView } from '@/lib/lazy';

/* The side cards of screen 15 (codes, promotions, referral): server-rendered, hydrated after the editor. */
export const CodesCard = lazyView(() => import('./PlansSide').then((m) => m.CodesCard));
export const PromoPlansCard = lazyView(() => import('./PlansSide').then((m) => m.PromoPlansCard));
export const ReferralCard = lazyView(() => import('./PlansSide').then((m) => m.ReferralCard));
