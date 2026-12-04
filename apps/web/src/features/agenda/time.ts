/**
 * Wall-clock helpers in the unit's time zone for the browser (same rules as the API: a local
 * time in a DST gap moves forward; an ambiguous one is its first occurrence).
 */
const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string) {
  let f = cache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
    cache.set(timeZone, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export interface Local {
  readonly date: string;
  readonly time: string;
  readonly minutes: number;
  readonly weekday: number;
}

export function local(instant: Date | string, timeZone: string): Local {
  const parts = fmt(timeZone).formatToParts(new Date(instant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  const h = Number(get('hour'));
  const m = Number(get('minute'));
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${pad(h)}:${pad(m)}`, minutes: h * 60 + m, weekday: WD[get('weekday')] ?? 0 };
}

function offset(instant: number, timeZone: string) {
  const l = local(new Date(instant), timeZone);
  const [y, mo, d] = l.date.split('-').map(Number) as [number, number, number];
  return (Date.UTC(y, mo - 1, d, Math.floor(l.minutes / 60), l.minutes % 60) - (instant - (instant % 60_000))) / 60_000;
}

export function toInstant(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, hh, mm);
  const offsets = [...new Set([offset(wall - 14 * 3_600_000, timeZone), offset(wall, timeZone), offset(wall + 14 * 3_600_000, timeZone)])];
  const valid = offsets
    .map((o) => wall - o * 60_000)
    .filter((c) => {
      const l = local(new Date(c), timeZone);
      return l.date === date && l.minutes === hh * 60 + mm;
    });
  if (valid.length) return new Date(Math.min(...valid));
  return new Date(wall - Math.min(...offsets) * 60_000);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Monday of the week holding `date` (weeks start on Monday in the agenda). */
export function weekStart(date: string): string {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

/** A date as a UTC-noon Date, for Intl formatting of a calendar day without zone surprises. */
export const dayAsDate = (date: string) => new Date(`${date}T12:00:00Z`);
export const today = (timeZone: string) => local(new Date(), timeZone).date;
export const isDate = (v: string | null | undefined): v is string => !!v && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
export const minutesToTime = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const timeToMinutes = (t: string) => {
  const [h = 0, m = 0] = t.split(':').map(Number);
  return h * 60 + m;
};
