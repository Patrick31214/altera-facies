'use client';

import { lazyView } from '@/lib/lazy';

/*
 * The finance page behind an overlay opened by direct load (a shared link, a notification): its code
 * arrives as its own chunk, so the sheet the person came for is interactive first.
 */
export const LazyReceivablesView = lazyView(() => import('./ReceivablesView').then((m) => m.ReceivablesView));
export const LazyExpensesView = lazyView(() => import('./ExpensesView').then((m) => m.ExpensesView));
export const LazyPricingView = lazyView(() => import('./PricingView').then((m) => m.PricingView));
export const LazySettingsView = lazyView(() => import('./SettingsView').then((m) => m.SettingsView));
