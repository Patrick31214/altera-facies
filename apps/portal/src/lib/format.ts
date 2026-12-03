import type { Locale } from '@/i18n/types';

/**
 * Dates and times as the patient reads them: in the clinic's time zone (an appointment at
 * 15:30 in São Paulo is 15:30 wherever the phone is), in the patient's language.
 */
const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: Locale, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { timeZone, ...options });
    cache.set(key, f);
  }
  return f;
}

/** "10 dez, 15:30" (screen 11's appointment card). */
export function formatDayTime(iso: string, locale: Locale, timeZone: string): string {
  const d = new Date(iso);
  const day = fmt(locale, timeZone, { day: 'numeric', month: 'short' }).format(d).replace(/\.$/, '').replace(' de ', ' ');
  return `${day}, ${formatTime(iso, locale, timeZone)}`;
}

/** "qua., 10 de dez." — the weekday helps to place an appointment. */
export function formatWeekdayDate(iso: string, locale: Locale, timeZone: string): string {
  return fmt(locale, timeZone, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
}

export function formatTime(iso: string, locale: Locale, timeZone: string): string {
  return fmt(locale, timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** "10/12/2026" in the locale's order. */
export function formatDate(iso: string, locale: Locale, timeZone: string): string {
  return fmt(locale, timeZone, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
}

/** "10 dez" (compact list labels, screen 11's treatment chips). */
export function formatShortDay(iso: string, locale: Locale, timeZone: string): string {
  return fmt(locale, timeZone, { day: 'numeric', month: 'short' }).format(new Date(iso)).replace(/\.$/, '').replace(' de ', ' ');
}

/** The first given name ("Helena Duarte" → "Helena"). */
export function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? '';
}

/** Initials for an avatar ("Clínica Aurora" → "CA"). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

/** Whether two instants fall on the same calendar day in a time zone (chat day separators). */
export function sameDay(a: string, b: string, timeZone: string): boolean {
  const f = fmt('pt-BR', timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date(a)) === f.format(new Date(b));
}
