import type { paths } from '@af/sdk';
import type { PillTone } from '@af/ui';
import type { Locale } from '@/i18n/types';

/**
 * Pure helpers of the patient's plan, documents and payments sections (unit tested): the API
 * shapes, what each status reads as, how lists are grouped and how money and calendar dates are
 * written in the patient's language.
 */
type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } } ? Json<R> : T extends { responses: { 201: infer R } } ? Json<R> : never;

export type PortalPlanRow = Ok<paths['/portal/beauty-plans']['get']>['items'][number];
export type PortalPlan = Ok<paths['/portal/patients/{patientId}/beauty-plans/{planId}']['get']>;
export type PortalPlanCharge = PortalPlan['payment']['charges'][number];
export type PortalDocument = Ok<paths['/portal/documents']['get']>['items'][number];
export type PortalCharge = Ok<paths['/portal/payments']['get']>['items'][number];
export type ChargeStatus = PortalCharge['status'];
export type PlanStatus = PortalPlan['status'];
export type PayOption = 'cash' | 'card' | 'per_step';
export type SigningView = Ok<paths['/documents/signing/{token}']['get']>;
export type SigningReading = Ok<paths['/documents/signing/{token}/verify']['post']>;

export const CHARGE_TONE: Record<ChargeStatus, PillTone> = {
  open: 'warn',
  processing: 'warn',
  paid: 'ok',
  partially_refunded: 'neutral',
  refunded: 'neutral',
  expired: 'line',
  canceled: 'line',
  disputed: 'err',
};

export const PLAN_TONE: Record<PlanStatus, PillTone> = {
  draft: 'line',
  sent: 'warn',
  viewed: 'warn',
  accepted: 'ok',
  in_progress: 'ok',
  completed: 'ok',
  declined: 'neutral',
  expired: 'neutral',
  cancelled: 'neutral',
};

/** "R$ 4.850,00" in the patient's language (the currency is the clinic's). */
export function formatMoney(cents: number, currency: string, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}

/** A calendar date ("2026-12-10") as "10 dez", never shifted to another time zone. */
export function calendarDay(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(/\.$/, '')
    .replace(' de ', ' ');
}

/** The payment options a plan offers, in the order the patient sees them. */
export function planOptions(o: PortalPlan['options']): PayOption[] {
  const out: PayOption[] = [];
  if (o.cash) out.push('cash');
  if (o.card) out.push('card');
  if (o.perStep) out.push('per_step');
  return out;
}

/** Waiting for the patient's signature first (oldest link expiring first), then the rest, newest first. */
export function sortDocuments<T extends Pick<PortalDocument, 'awaitingSignature' | 'issuedAt' | 'linkExpiresAt'>>(docs: readonly T[]): T[] {
  return [...docs].sort((a, b) => {
    if (a.awaitingSignature !== b.awaitingSignature) return a.awaitingSignature ? -1 : 1;
    if (a.awaitingSignature) return (a.linkExpiresAt ?? '9999').localeCompare(b.linkExpiresAt ?? '9999');
    return b.issuedAt.localeCompare(a.issuedAt);
  });
}

/** Open charges first (the one expiring first on top), then the others, newest first. */
export function sortCharges<T extends Pick<PortalCharge, 'payUrl' | 'expiresAt' | 'paidAt'> & { createdAt?: string }>(charges: readonly T[]): T[] {
  const when = (c: T) => c.paidAt ?? c.createdAt ?? c.expiresAt;
  return [...charges].sort((a, b) => {
    const pa = a.payUrl !== null;
    const pb = b.payUrl !== null;
    if (pa !== pb) return pa ? -1 : 1;
    if (pa) return a.expiresAt.localeCompare(b.expiresAt);
    return when(b).localeCompare(when(a));
  });
}

/** The plans waiting for the patient's approval come first, then the rest by when they were sent. */
export function sortPlans<T extends Pick<PortalPlanRow, 'awaitingAcceptance' | 'sentAt'>>(plans: readonly T[]): T[] {
  return [...plans].sort((a, b) => Number(b.awaitingAcceptance) - Number(a.awaitingAcceptance) || (b.sentAt ?? '').localeCompare(a.sentAt ?? ''));
}

/** Where the patient is in signing: the link's state, the code sent, the reading unlocked by it. */
export function signStep(view: Pick<SigningView, 'status' | 'sealAvailable' | 'code'>, reading: Pick<SigningReading, 'accessExpiresAt'> | null, now: number): 'closed' | 'unavailable' | 'channel' | 'code' | 'read' {
  if (view.status !== 'pending') return 'closed';
  if (!view.sealAvailable) return 'unavailable';
  if (reading && Date.parse(reading.accessExpiresAt) > now) return 'read';
  if (view.code && Date.parse(view.code.expiresAt) > now && view.code.attemptsLeft > 0) return 'code';
  return 'channel';
}

export type SignErrorKey =
  | 'sign.err.wrongCode'
  | 'sign.err.codeExpired'
  | 'sign.err.accessExpired'
  | 'sign.err.noCode'
  | 'sign.err.tooManyCodes'
  | 'sign.err.wait'
  | 'sign.err.whatsapp'
  | 'sign.err.expired'
  | 'sign.err.locked'
  | 'sign.err.cancelled'
  | 'sign.err.unavailable'
  | 'sign.err.optionLocked'
  | 'sign.err.planExpired'
  | 'sign.err.generic';

/** The message of a failed signing or payment step, with what the patient can do next. */
export function signError(code: string, details: Record<string, unknown>): { key: SignErrorKey; params?: Record<string, number> } {
  const reason = typeof details.reason === 'string' ? details.reason : null;
  switch (code) {
    case 'otp_invalid':
      if (reason === 'wrong_code') return { key: 'sign.err.wrongCode', params: { n: Number(details.attemptsLeft ?? 0) } };
      if (reason === 'code_expired') return { key: 'sign.err.codeExpired' };
      if (reason === 'access_expired' || reason === 'access_invalid') return { key: 'sign.err.accessExpired' };
      return { key: 'sign.err.noCode' };
    case 'rate_limited':
      return reason === 'too_many_codes' ? { key: 'sign.err.tooManyCodes' } : { key: 'sign.err.wait' };
    case 'channel_not_connected':
      return { key: 'sign.err.whatsapp' };
    case 'link_expired':
      return { key: 'sign.err.expired' };
    case 'link_revoked':
      return reason === 'locked' ? { key: 'sign.err.locked' } : { key: 'sign.err.cancelled' };
    case 'signature_not_configured':
      return { key: 'sign.err.unavailable' };
    case 'invalid_state':
      return reason === 'plan_expired' ? { key: 'sign.err.planExpired' } : { key: 'sign.err.generic' };
    case 'conflict':
      return reason === 'option_locked' ? { key: 'sign.err.optionLocked' } : { key: 'sign.err.generic' };
    default:
      return { key: 'sign.err.generic' };
  }
}
