'use client';

import { lazyView } from '@/lib/lazy';

/** The record under an overlay opened directly: its code loads after the overlay's. */
export const PatientRecordBackdrop = lazyView(() => import('./PatientRecord').then((m) => m.PatientRecord));
