import { addDays } from './time';

/** The range of local dates a view shows (a week starts on Monday). */
export function rangeOf(view: 'dia' | 'semana' | 'mes', date: string, weekStartOf: (d: string) => string): { from: string; to: string } {
  if (view === 'semana') {
    const from = weekStartOf(date);
    return { from, to: addDays(from, 6) };
  }
  return { from: date, to: date };
}
