'use client';

import { lazyView } from '@/lib/lazy';
import type { PanelProps } from '../PatientRecord';

// The Beauty Passport module (its own chunk).
const PatientPassport = lazyView(() => import('../../passport/PatientPassport').then((m) => m.PatientPassport));

/** Passport tab: the history with lots, the alerts and the share links (Beauty Passport module). */
export function PassportPanel({ patient }: PanelProps) {
  return <PatientPassport patientId={patient.id} archived={patient.archived} />;
}
