import { addDays, addMonthsClamped, weekdayOf } from './time';

/**
 * Recurrence rules of appointment series (a small, explicit subset of RFC 5545 RRULE):
 * - daily every N days;
 * - weekly every N weeks on chosen weekdays (default: the first date's weekday);
 * - monthly every N months on the first date's day of month, clamped to short months.
 * The rule ends after `count` occurrences or on `until` (inclusive). Dates are local to the
 * unit; times are applied per occurrence, so a 09:00 series stays 09:00 across DST changes.
 */
export interface RecurrenceRule {
  readonly frequency: 'daily' | 'weekly' | 'monthly';
  readonly interval: number;
  readonly weekdays: readonly number[];
  readonly startsOn: string;
  readonly until: string | null;
  readonly count: number | null;
}

/** Hard limits: one series never generates more than this, nor further than two years. */
export const MAX_OCCURRENCES = 200;
export const MAX_SPAN_DAYS = 731;

export function occurrences(rule: RecurrenceRule): string[] {
  const out: string[] = [];
  const limit = Math.min(rule.count ?? MAX_OCCURRENCES, MAX_OCCURRENCES);
  const horizon = addDays(rule.startsOn, MAX_SPAN_DAYS);
  const last = rule.until && rule.until < horizon ? rule.until : horizon;
  const interval = Math.max(1, rule.interval);
  const push = (d: string) => {
    if (d < rule.startsOn || d > last || out.length >= limit) return false;
    out.push(d);
    return true;
  };
  if (rule.frequency === 'daily') {
    for (let d = rule.startsOn; d <= last && out.length < limit; d = addDays(d, interval)) push(d);
  } else if (rule.frequency === 'weekly') {
    const days = [...new Set(rule.weekdays.length ? rule.weekdays : [weekdayOf(rule.startsOn)])].sort((a, b) => a - b);
    // Weeks start on Sunday; the first week is the one holding the start date.
    let weekStart = addDays(rule.startsOn, -weekdayOf(rule.startsOn));
    while (weekStart <= last && out.length < limit) {
      for (const wd of days) push(addDays(weekStart, wd));
      weekStart = addDays(weekStart, 7 * interval);
    }
  } else {
    const dom = Number(rule.startsOn.slice(8, 10));
    for (let i = 0; out.length < limit; i += interval) {
      const d = addMonthsClamped(rule.startsOn, i, dom);
      if (d > last) break;
      push(d);
    }
  }
  return out;
}
