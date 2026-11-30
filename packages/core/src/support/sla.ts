/**
 * Support SLA calendar. Targets are minutes either around the clock or in business hours
 * (Monday to Friday, 09:00–18:00 in the support team's time zone).
 */
export const SUPPORT_TIME_ZONE = 'America/Sao_Paulo';
export const BUSINESS_START_HOUR = 9;
export const BUSINESS_END_HOUR = 18;

export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export const PRIORITIES: readonly Priority[] = ['low', 'normal', 'high', 'urgent'];

/** Targets used when the Founder has not configured a priority yet. */
export const DEFAULT_SLA: Record<Priority, { firstResponseMinutes: number; resolutionMinutes: number; businessHours: boolean }> = {
  urgent: { firstResponseMinutes: 15, resolutionMinutes: 240, businessHours: false },
  high: { firstResponseMinutes: 60, resolutionMinutes: 480, businessHours: false },
  normal: { firstResponseMinutes: 240, resolutionMinutes: 1440, businessHours: true },
  low: { firstResponseMinutes: 1440, resolutionMinutes: 4320, businessHours: true },
};

interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const fmt = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    fmt.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(at: Date, tz: string = SUPPORT_TIME_ZONE): Parts {
  const p = Object.fromEntries(formatter(tz).formatToParts(at).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), weekday: WEEKDAYS[p.weekday as string] ?? 0 };
}

/** The instant of a wall-clock time in a time zone (exact across DST changes). */
export function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, tz: string = SUPPORT_TIME_ZONE): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let instant = guess;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(instant), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    instant += guess - asUtc;
  }
  return new Date(instant);
}

/** Adds minutes, counting only business hours when asked. */
export function addSlaMinutes(from: Date, minutes: number, businessHours: boolean, tz: string = SUPPORT_TIME_ZONE): Date {
  if (!businessHours) return new Date(from.getTime() + minutes * 60_000);
  let remaining = minutes;
  let cursor = from;
  for (let guard = 0; guard < 4000; guard++) {
    const p = zonedParts(cursor, tz);
    const open = zonedInstant(p.year, p.month, p.day, BUSINESS_START_HOUR, 0, tz);
    const close = zonedInstant(p.year, p.month, p.day, BUSINESS_END_HOUR, 0, tz);
    const workday = p.weekday >= 1 && p.weekday <= 5;
    if (workday && cursor < close) {
      const start = cursor < open ? open : cursor;
      const available = (close.getTime() - start.getTime()) / 60_000;
      if (remaining <= available) return new Date(start.getTime() + remaining * 60_000);
      remaining -= available;
    }
    // Next day at 00:00 local.
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + 86_400_000);
    cursor = zonedInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, tz);
  }
  throw new Error('SLA calendar did not converge');
}

export type SlaState = 'ok' | 'at_risk' | 'breached' | 'met';

/** The state of one target: met (done in time), breached, at risk (last 25% of the window) or ok. */
export function slaState(createdAt: Date, dueAt: Date, doneAt: Date | null, now: Date): SlaState {
  if (doneAt) return doneAt <= dueAt ? 'met' : 'breached';
  if (now > dueAt) return 'breached';
  const total = dueAt.getTime() - createdAt.getTime();
  return total > 0 && dueAt.getTime() - now.getTime() <= total * 0.25 ? 'at_risk' : 'ok';
}
