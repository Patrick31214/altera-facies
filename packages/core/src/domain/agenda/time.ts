/**
 * Wall-clock time in a unit's IANA time zone, correct across daylight-saving changes.
 *
 * - `zonedToUtc('2026-03-08', '02:30', 'America/New_York')`: a local time that does not exist
 *   (the clock jumps 02:00 → 03:00) moves forward by the gap (03:30 local); an ambiguous local
 *   time (the clock goes back) resolves to its first occurrence.
 * - Dates are `YYYY-MM-DD` and times `HH:MM` (or `HH:MM:SS`), always local to the zone.
 */
const DTF = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = DTF.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    DTF.set(timeZone, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalParts {
  readonly date: string;
  /** HH:MM */
  readonly time: string;
  readonly weekday: number;
  /** Minutes since local midnight. */
  readonly minutes: number;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function fields(instant: number, timeZone: string) {
  const parts = formatter(timeZone).formatToParts(new Date(instant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), h: Number(get('hour')), mi: Number(get('minute')), s: Number(get('second')), wd: WEEKDAYS[get('weekday')] ?? 0 };
}

export function isTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** Offset of the zone from UTC at an instant, in minutes (local − UTC). */
export function offsetMinutes(instant: number, timeZone: string): number {
  const f = fields(instant, timeZone);
  const asUtc = Date.UTC(f.y, f.m - 1, f.d, f.h, f.mi, f.s);
  return Math.round((asUtc - (instant - (instant % 1000))) / 60_000);
}

export function localParts(instant: Date, timeZone: string): LocalParts {
  const f = fields(instant.getTime(), timeZone);
  return { date: `${pad(f.y, 4)}-${pad(f.m)}-${pad(f.d)}`, time: `${pad(f.h)}:${pad(f.mi)}`, weekday: f.wd, minutes: f.h * 60 + f.mi };
}

export const localDateOf = (instant: Date, timeZone: string) => localParts(instant, timeZone).date;

export function parseTime(time: string): number {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
}

export function formatTime(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** The instant of a local date and time in a zone (see the module note for gaps and overlaps). */
export function zonedToUtc(date: string, time: string, timeZone: string): Date {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const minutes = parseTime(time);
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const offsets = [...new Set([offsetMinutes(wall - 14 * 3_600_000, timeZone), offsetMinutes(wall, timeZone), offsetMinutes(wall + 14 * 3_600_000, timeZone)])];
  const valid = offsets
    .map((o) => wall - o * 60_000)
    .filter((c) => {
      const f = fields(c, timeZone);
      return Date.UTC(f.y, f.m - 1, f.d, f.h, f.mi) === wall;
    })
    .sort((a, b) => a - b);
  if (valid.length) return new Date(valid[0]!);
  // In a spring-forward gap: keep the offset from before the jump, i.e. move forward by the gap.
  return new Date(wall - Math.min(...offsets) * 60_000);
}

/** [start, end) of a local day. */
export function dayRange(date: string, timeZone: string): [Date, Date] {
  return [zonedToUtc(date, '00:00', timeZone), zonedToUtc(addDays(date, 1), '00:00', timeZone)];
}

export function addDays(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function weekdayOf(date: string): number {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  const [a = 0, b = 1, c = 1] = from.split('-').map(Number);
  const [x = 0, y = 1, z = 1] = to.split('-').map(Number);
  return Math.round((Date.UTC(x, y - 1, z) - Date.UTC(a, b - 1, c)) / 86_400_000);
}

/** Same day of month `months` later, clamped to the month's last day (31 Jan → 28/29 Feb). */
export function addMonthsClamped(date: string, months: number, dayOfMonth: number): string {
  const [y = 0, m = 1] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${pad(first.getUTCFullYear(), 4)}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(dayOfMonth, last))}`;
}

export const zDateRe = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const zTimeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isRealDate(date: string): boolean {
  if (!zDateRe.test(date)) return false;
  return addDays(date, 0) === date;
}
