import type { LgpdLegalBasis, LgpdRequestKind, LgpdRequestStatus, LgpdSection } from '@af/db';

/**
 * LGPD data subject rights: pure rules (unit-tested to the branch). The LGPD (art. 19, II) gives
 * up to 15 days for a complete answer; the organization may promise less. Exports are kept for a
 * few days and then their file is purged (the request record stays).
 */
export const LGPD_POLICY = {
  maxResponseDays: 15,
  defaults: { responseDays: 15, exportTtlDays: 7 },
  maxExportTtlDays: 30,
  /** The signed download address works for a few minutes only. */
  downloadUrlSeconds: 300,
  /** The confirmation code sent before a patient downloads their export. */
  downloadCode: { digits: 6, ttlSeconds: 600, maxAttempts: 5 },
  /** Remind the assignee this long before the deadline. */
  dueSoonMs: 3 * 86_400_000,
  /** After the deadline, escalate again every this often. */
  reEscalateMs: 2 * 86_400_000,
  /** Export build attempts before it fails for good. */
  maxExportAttempts: 3,
  /** Open requests of the same kind one patient may have at once. */
  maxOpenPerKind: 3,
} as const;

export const LGPD_KINDS = ['export', 'correction', 'deletion'] as const satisfies readonly LgpdRequestKind[];
export const LGPD_SECTIONS = ['identity', 'contact', 'address', 'anamnesis', 'clinical_record', 'other'] as const satisfies readonly LgpdSection[];
export const LGPD_LEGAL_BASES = ['legal_retention', 'regular_exercise_of_rights', 'health_protection', 'consent_withdrawn', 'not_applicable', 'other'] as const satisfies readonly LgpdLegalBasis[];

/**
 * Consents the patient may withdraw in the portal. Treatment and health-data processing for care
 * are not consent-revocable there: the clinic must keep the clinical record (CFM Res. 1.821/2007,
 * Lei 13.787/2018: at least 20 years) and process it to protect the patient's health (LGPD art.
 * 11, II, "f"); the portal explains why and offers the deletion request instead.
 */
const NOT_REVOCABLE_IN_PORTAL = new Set(['treatment', 'data_processing']);
export const consentRevocableInPortal = (purpose: string): boolean => !NOT_REVOCABLE_IN_PORTAL.has(purpose);

export const dueAfter = (from: Date, days: number): Date => new Date(from.getTime() + days * 86_400_000);
export const exportExpiry = (readyAt: Date, ttlDays: number): Date => new Date(readyAt.getTime() + ttlDays * 86_400_000);

export type DeadlineState = 'done' | 'on_time' | 'due_soon' | 'overdue';

/** Whether a request is closed, on time, close to its deadline or late. */
export function deadlineState(status: LgpdRequestStatus, dueAt: Date, now: Date): DeadlineState {
  if (!isOpenStatus(status)) return 'done';
  const left = dueAt.getTime() - now.getTime();
  if (left <= 0) return 'overdue';
  if (left <= LGPD_POLICY.dueSoonMs) return 'due_soon';
  return 'on_time';
}

export const isOpenStatus = (status: LgpdRequestStatus): boolean => status === 'open' || status === 'in_review';

/**
 * The escalation step a request needs now, or null. Level 1: a reminder close to the deadline
 * (assignee, or the decision holders of the unit when nobody is assigned). Level 2: overdue —
 * every decision holder of the organization. Level 3+: still overdue, repeated every
 * `reEscalateMs`, urgent.
 */
export function escalationStep(r: { status: LgpdRequestStatus; dueAt: Date; escalationLevel: number; lastEscalatedAt: Date | null }, now: Date): { level: number; audience: 'assignee' | 'organization'; urgent: boolean } | null {
  const state = deadlineState(r.status, r.dueAt, now);
  if (state === 'done' || state === 'on_time') return null;
  if (state === 'due_soon') return r.escalationLevel < 1 ? { level: 1, audience: 'assignee', urgent: false } : null;
  if (r.escalationLevel < 2) return { level: 2, audience: 'organization', urgent: false };
  if (r.lastEscalatedAt && now.getTime() - r.lastEscalatedAt.getTime() < LGPD_POLICY.reEscalateMs) return null;
  return { level: r.escalationLevel + 1, audience: 'organization', urgent: true };
}

/** Whether a person may assign, decide or cancel a request in its status. */
export function moveProblem(r: { kind: LgpdRequestKind; status: LgpdRequestStatus }): 'closed' | 'export_is_automatic' | null {
  if (!isOpenStatus(r.status)) return 'closed';
  // An export is built by its job at once: nobody assigns, decides or cancels it.
  if (r.kind === 'export') return 'export_is_automatic';
  return null;
}

/** A rejection must say on what legal ground; "not applicable" only fits a request that is not a right. */
export function rejectionProblem(kind: LgpdRequestKind, basis: LgpdLegalBasis): 'basis_not_for_rejection' | null {
  if (basis === 'consent_withdrawn') return 'basis_not_for_rejection';
  if (kind === 'deletion' && basis === 'not_applicable') return 'basis_not_for_rejection';
  return null;
}

/** Export file name inside the encrypted archive ("dados-AF-0042-2026-12-03.zip"). */
export function exportFileName(recordNumber: number, at: Date): string {
  return `dados-AF-${String(recordNumber).padStart(4, '0')}-${at.toISOString().slice(0, 10)}.zip`;
}
