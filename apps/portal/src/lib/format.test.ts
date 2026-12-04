import { describe, expect, it } from 'vitest';
import { firstName, formatDate, formatDayTime, formatShortDay, formatTime, formatWeekdayDate, initials, sameDay } from './format';

const SP = 'America/Sao_Paulo';
// 10 Dec 2026 15:30 in São Paulo (UTC-3).
const AT = '2026-12-10T18:30:00.000Z';

describe('portal formatting', () => {
  it('shows times in the clinic’s time zone, whatever the device', () => {
    expect(formatTime(AT, 'pt-BR', SP)).toBe('15:30');
    expect(formatTime(AT, 'pt-BR', 'Europe/Lisbon')).toBe('18:30');
    expect(formatDayTime(AT, 'pt-BR', SP)).toBe('10 dez, 15:30');
    expect(formatDayTime(AT, 'en', SP)).toMatch(/^Dec 10, 15:30$/);
    expect(formatShortDay(AT, 'pt-BR', SP)).toBe('10 dez');
    expect(formatDate(AT, 'pt-BR', SP)).toBe('10/12/2026');
    expect(formatDate(AT, 'en', SP)).toBe('12/10/2026');
    expect(formatWeekdayDate(AT, 'pt-BR', SP)).toMatch(/qui/);
  });

  it('a late evening in São Paulo is still the same day there', () => {
    expect(sameDay('2026-12-10T02:00:00Z', '2026-12-09T13:00:00Z', SP)).toBe(true);
    expect(sameDay('2026-12-10T04:00:00Z', '2026-12-09T13:00:00Z', SP)).toBe(false);
  });

  it('names and initials', () => {
    expect(firstName('  Helena   Duarte ')).toBe('Helena');
    expect(firstName('')).toBe('');
    expect(initials('Clínica Aurora')).toBe('CA');
    expect(initials('Aurora')).toBe('A');
    expect(initials('Clínica de Estética Aurora')).toBe('CA');
    expect(initials(' ')).toBe('');
  });
});
