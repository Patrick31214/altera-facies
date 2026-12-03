/** Pure helpers of the aftercare screens (unit-tested). */

export type CareStatus = 'pending_signature' | 'starting' | 'active' | 'completed' | 'cancelled' | 'no_consent' | 'expired';
/** The follow-ups a patient sees: in progress, or finished with their conversation. */
export type VisibleStatus = 'starting' | 'active' | 'completed';

const ORDER: Record<VisibleStatus, number> = { active: 0, starting: 1, completed: 2 };

export function isVisible<T extends { status: CareStatus }>(p: T): p is T & { status: VisibleStatus } {
  return p.status === 'active' || p.status === 'starting' || p.status === 'completed';
}

/** In progress first (the most recent procedure first), then the finished ones. */
export function visiblePlans<T extends { status: CareStatus; procedureAt: string }>(plans: readonly T[]): (T & { status: VisibleStatus })[] {
  return plans.filter(isVisible).sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.procedureAt.localeCompare(a.procedureAt));
}

/** Whole days since the procedure, in the clinic's calendar ("Dia 2 após o procedimento"). */
export function dayAfter(procedureAt: string, at: string, timeZone: string): number {
  const ymd = (iso: string) => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
    return Date.parse(`${parts}T00:00:00Z`);
  };
  return Math.max(0, Math.round((ymd(at) - ymd(procedureAt)) / 86_400_000));
}

/** Messages grouped by that day, oldest first (the chat's day separators). */
export function groupByDay<M extends { createdAt: string }>(messages: readonly M[], procedureAt: string, timeZone: string): { day: number; messages: M[] }[] {
  const sorted = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const groups: { day: number; messages: M[] }[] = [];
  for (const m of sorted) {
    const day = dayAfter(procedureAt, m.createdAt, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.messages.push(m);
    else groups.push({ day, messages: [m] });
  }
  return groups;
}

/** The phone number as a tel: link (digits and a leading +). */
export function telHref(phone: string): string {
  const trimmed = phone.trim();
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${trimmed.replace(/\D/g, '')}`;
}

/** Re-reads after a send: the Care AI answers within seconds; reads stop once it has. */
export const FOLLOW_UP_REFRESH_MS = [3_000, 8_000, 15_000, 30_000, 60_000] as const;
