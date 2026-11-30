/**
 * Calendar maths on ISO dates ("YYYY-MM-DD"). A calendar date has no time zone, so everything here works in
 * UTC on purpose: the same string always means the same day, wherever the browser is.
 */

export type IsoDate = string;

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DateParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
}

export function isValidIsoDate(value: string): boolean {
  return parseIsoDate(value) !== null;
}

export function parseIsoDate(value: string): DateParts | null {
  const match = ISO_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function toIsoDate({ year, month, day }: DateParts): IsoDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function toUtc({ year, month, day }: DateParts): Date {
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return date;
}

function fromUtc(date: Date): DateParts {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function addDays(parts: DateParts, days: number): DateParts {
  const date = toUtc(parts);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
}

/** Adds months, clamping the day to the target month's length (31 Jan + 1 month → 28/29 Feb). */
export function addMonths(parts: DateParts, months: number): DateParts {
  const total = parts.year * 12 + (parts.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return { year, month, day: Math.min(parts.day, daysInMonth(year, month)) };
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(parts: DateParts): number {
  return toUtc(parts).getUTCDay();
}

export function compareDates(a: DateParts, b: DateParts): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

export function sameDay(a: DateParts | null, b: DateParts | null): boolean {
  return !!a && !!b && compareDates(a, b) === 0;
}

/** Today's calendar date in the given IANA time zone (defaults to the browser's). */
export function todayParts(timeZone?: string): DateParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** First day of the week for a locale (0 = Sunday, 1 = Monday). */
export function firstDayOfWeek(locale: string): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const firstDay = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    if (typeof firstDay === 'number') return firstDay % 7;
  } catch {
    // Fall through to the table below.
  }
  const region = new Intl.Locale(locale).maximize().region ?? '';
  const sundayFirst = [
    'BR',
    'US',
    'CA',
    'MX',
    'JP',
    'IL',
    'PH',
    'PE',
    'CO',
    'VE',
    'GT',
    'HN',
    'SV',
    'NI',
    'PA',
    'DO',
    'PR',
    'BO',
    'PY',
  ];
  return sundayFirst.includes(region) ? 0 : 1;
}

/** A 6×7 grid of the days shown for a month view, starting on the locale's first weekday. */
export function monthGrid(year: number, month: number, weekStartsOn: number): DateParts[][] {
  const first: DateParts = { year, month, day: 1 };
  const offset = (weekday(first) - weekStartsOn + 7) % 7;
  let cursor = addDays(first, -offset);
  const weeks: DateParts[][] = [];
  for (let w = 0; w < 6; w += 1) {
    const week: DateParts[] = [];
    for (let d = 0; d < 7; d += 1) {
      week.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }
  return weeks;
}

/** Narrow/short weekday names for the locale, ordered from `weekStartsOn`. */
export function weekdayNames(
  locale: string,
  weekStartsOn: number,
  style: 'narrow' | 'short' | 'long',
): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' });
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, i) =>
    formatter.format(new Date(Date.UTC(2023, 0, 1 + ((weekStartsOn + i) % 7)))),
  );
}

export function formatMonthYear(locale: string, year: number, month: number): string {
  const text = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    toUtc({ year, month, day: 1 }),
  );
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

export function formatDateLong(locale: string, parts: DateParts): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(toUtc(parts));
}

/** Order of the day/month/year fields in the locale's numeric short date (e.g. pt-BR → d m y). */
export function dateFieldOrder(locale: string): Array<'day' | 'month' | 'year'> {
  const order = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .formatToParts(new Date(Date.UTC(2023, 10, 22)))
    .map((p) => p.type)
    .filter((t): t is 'day' | 'month' | 'year' => t === 'day' || t === 'month' || t === 'year');
  return order.length === 3 ? order : ['day', 'month', 'year'];
}

/** Formats as the locale's numeric date with "/" separators: pt-BR → 22/11/2023, en → 11/22/2023. */
export function formatDateNumeric(locale: string, parts: DateParts): string {
  return dateFieldOrder(locale)
    .map((field) =>
      field === 'year' ? String(parts.year).padStart(4, '0') : String(parts[field]).padStart(2, '0'),
    )
    .join('/');
}

/** Parses text typed in the locale's numeric order ("22/11/2023", "22112023", "22-11-2023"). */
export function parseDateNumeric(locale: string, text: string): DateParts | null {
  const digits = text.replace(/\D/g, '');
  if (digits.length !== 8) return null;
  const order = dateFieldOrder(locale);
  const values: Partial<DateParts> = {};
  let index = 0;
  for (const field of order) {
    const length = field === 'year' ? 4 : 2;
    values[field] = Number(digits.slice(index, index + length));
    index += length;
  }
  const candidate = { year: values.year ?? 0, month: values.month ?? 0, day: values.day ?? 0 };
  return parseIsoDate(toIsoDate(candidate));
}

/** Inserts "/" while typing a numeric date in the locale's order: "2211" → "22/11". */
export function maskDateInput(locale: string, text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 8);
  const order = dateFieldOrder(locale);
  const lengths = order.map((field) => (field === 'year' ? 4 : 2));
  const out: string[] = [];
  let index = 0;
  for (const length of lengths) {
    if (index >= digits.length) break;
    out.push(digits.slice(index, index + length));
    index += length;
  }
  return out.join('/');
}
