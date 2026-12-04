'use client';

import { lazyView } from '@/lib/lazy';

/** The list under an overlay opened directly: its code loads after the overlay's. */
export const PatientsBackdrop = lazyView(() => import('./PatientsList').then((m) => m.PatientsList));
