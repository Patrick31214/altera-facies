import { describe, expect, it } from 'vitest';
import {
  LGPD_POLICY,
  consentRevocableInPortal,
  deadlineState,
  dueAfter,
  escalationStep,
  exportExpiry,
  exportFileName,
  isOpenStatus,
  moveProblem,
  rejectionProblem,
} from '../src/domain/lgpd/policy';

const NOW = new Date('2026-12-03T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 86_400_000;

describe('LGPD request rules (pure)', () => {
  it('computes deadlines and export expiry in days', () => {
    expect(dueAfter(NOW, 15).toISOString()).toBe('2026-12-18T12:00:00.000Z');
    expect(exportExpiry(NOW, 7).toISOString()).toBe('2026-12-10T12:00:00.000Z');
    expect(exportFileName(42, NOW)).toBe('dados-AF-0042-2026-12-03.zip');
    expect(exportFileName(12345, NOW)).toBe('dados-AF-12345-2026-12-03.zip');
  });

  it('reads the deadline state of open and closed requests', () => {
    expect(deadlineState('completed', at(-DAY), NOW)).toBe('done');
    expect(deadlineState('rejected', at(DAY), NOW)).toBe('done');
    expect(deadlineState('cancelled', at(DAY), NOW)).toBe('done');
    expect(deadlineState('open', at(10 * DAY), NOW)).toBe('on_time');
    expect(deadlineState('in_review', at(LGPD_POLICY.dueSoonMs), NOW)).toBe('due_soon');
    expect(deadlineState('open', NOW, NOW)).toBe('overdue');
    expect(isOpenStatus('open')).toBe(true);
    expect(isOpenStatus('in_review')).toBe(true);
    expect(isOpenStatus('completed')).toBe(false);
  });

  it('escalates once before the deadline, then to the organization, then again urgently', () => {
    const base = { status: 'open' as const, escalationLevel: 0, lastEscalatedAt: null };
    expect(escalationStep({ ...base, dueAt: at(10 * DAY) }, NOW)).toBeNull();
    expect(escalationStep({ ...base, status: 'completed', dueAt: at(-DAY) }, NOW)).toBeNull();
    expect(escalationStep({ ...base, dueAt: at(DAY) }, NOW)).toEqual({ level: 1, audience: 'assignee', urgent: false });
    expect(escalationStep({ ...base, escalationLevel: 1, dueAt: at(DAY) }, NOW)).toBeNull();
    expect(escalationStep({ ...base, escalationLevel: 1, dueAt: at(-1) }, NOW)).toEqual({ level: 2, audience: 'organization', urgent: false });
    expect(escalationStep({ ...base, escalationLevel: 0, dueAt: at(-1) }, NOW)).toEqual({ level: 2, audience: 'organization', urgent: false });
    expect(escalationStep({ ...base, escalationLevel: 2, lastEscalatedAt: at(-DAY), dueAt: at(-3 * DAY) }, NOW)).toBeNull();
    expect(escalationStep({ ...base, escalationLevel: 2, lastEscalatedAt: at(-LGPD_POLICY.reEscalateMs), dueAt: at(-3 * DAY) }, NOW)).toEqual({ level: 3, audience: 'organization', urgent: true });
    expect(escalationStep({ ...base, escalationLevel: 3, lastEscalatedAt: null, dueAt: at(-3 * DAY) }, NOW)).toEqual({ level: 4, audience: 'organization', urgent: true });
  });

  it('allows moves only on open requests; exports are automatic', () => {
    expect(moveProblem({ kind: 'correction', status: 'open' })).toBeNull();
    expect(moveProblem({ kind: 'deletion', status: 'in_review' })).toBeNull();
    expect(moveProblem({ kind: 'correction', status: 'completed' })).toBe('closed');
    expect(moveProblem({ kind: 'export', status: 'in_review' })).toBe('export_is_automatic');
  });

  it('a rejection needs a basis that can justify it', () => {
    expect(rejectionProblem('correction', 'consent_withdrawn')).toBe('basis_not_for_rejection');
    expect(rejectionProblem('deletion', 'not_applicable')).toBe('basis_not_for_rejection');
    expect(rejectionProblem('correction', 'not_applicable')).toBeNull();
    expect(rejectionProblem('deletion', 'legal_retention')).toBeNull();
  });

  it('clinical care consents are not withdrawn in the portal; the others are', () => {
    expect(consentRevocableInPortal('treatment')).toBe(false);
    expect(consentRevocableInPortal('data_processing')).toBe(false);
    for (const p of ['marketing', 'messaging', 'passport_sharing', 'photo_capture', 'care_followup']) expect(consentRevocableInPortal(p)).toBe(true);
  });
});
