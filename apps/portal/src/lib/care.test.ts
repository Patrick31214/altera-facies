import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_REFRESH_MS, dayAfter, groupByDay, isVisible, telHref, visiblePlans } from './care';
import { deviceName, validTime } from './device';
import { fitWithin } from './image';
import { mergeById } from './lists';
import { negotiateLocale } from './negotiate';
import { isPublicPath } from './public-paths';

const SP = 'America/Sao_Paulo';

describe('aftercare', () => {
  it('shows follow-ups in progress first, then finished ones; never pending, cancelled or expired', () => {
    const plans = [
      { id: 'done', status: 'completed' as const, procedureAt: '2026-10-01T12:00:00Z' },
      { id: 'old', status: 'active' as const, procedureAt: '2026-11-01T12:00:00Z' },
      { id: 'new', status: 'active' as const, procedureAt: '2026-11-20T12:00:00Z' },
      { id: 'soon', status: 'starting' as const, procedureAt: '2026-11-25T12:00:00Z' },
      { id: 'x1', status: 'cancelled' as const, procedureAt: '2026-11-25T12:00:00Z' },
      { id: 'x2', status: 'pending_signature' as const, procedureAt: '2026-11-25T12:00:00Z' },
      { id: 'x3', status: 'expired' as const, procedureAt: '2026-11-25T12:00:00Z' },
      { id: 'x4', status: 'no_consent' as const, procedureAt: '2026-11-25T12:00:00Z' },
    ];
    expect(visiblePlans(plans).map((p) => p.id)).toEqual(['new', 'old', 'soon', 'done']);
    expect(isVisible({ status: 'completed' })).toBe(true);
    expect(isVisible({ status: 'cancelled' })).toBe(false);
  });

  it('counts days after the procedure in the clinic’s calendar', () => {
    const procedure = '2026-12-01T13:00:00Z'; // 10:00 in São Paulo
    expect(dayAfter(procedure, '2026-12-01T22:00:00Z', SP)).toBe(0);
    // 23:30 on 1 Dec in São Paulo is still day 0, though it is 2 Dec in UTC.
    expect(dayAfter(procedure, '2026-12-02T02:30:00Z', SP)).toBe(0);
    expect(dayAfter(procedure, '2026-12-03T12:00:00Z', SP)).toBe(2);
    expect(dayAfter(procedure, '2026-11-30T12:00:00Z', SP)).toBe(0);
  });

  it('groups the conversation by day, oldest first', () => {
    const procedure = '2026-12-01T13:00:00Z';
    const groups = groupByDay(
      [
        { id: 'c', createdAt: '2026-12-03T12:00:00Z' },
        { id: 'a', createdAt: '2026-12-01T15:00:00Z' },
        { id: 'b', createdAt: '2026-12-01T16:00:00Z' },
      ],
      procedure,
      SP,
    );
    expect(groups.map((g) => [g.day, g.messages.map((m) => m.id)])).toEqual([
      [0, ['a', 'b']],
      [2, ['c']],
    ]);
    expect(groupByDay([], procedure, SP)).toEqual([]);
  });

  it('calls the clinic with a clean tel: link', () => {
    expect(telHref('+55 (11) 3456-7890')).toBe('tel:+551134567890');
    expect(telHref(' (11) 3456-7890 ')).toBe('tel:1134567890');
  });

  it('re-reads a few times after a send, then stops', () => {
    expect(FOLLOW_UP_REFRESH_MS.length).toBeGreaterThan(0);
    expect([...FOLLOW_UP_REFRESH_MS]).toEqual([...FOLLOW_UP_REFRESH_MS].sort((a, b) => a - b));
  });
});

describe('small helpers', () => {
  it('fits photos within 2048 px, never enlarging', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(0, 0)).toEqual({ width: 1, height: 1 });
    expect(fitWithin(1000, 500, 100)).toEqual({ width: 100, height: 50 });
  });

  it('names devices and checks times', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone');
    expect(deviceName('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('iPad');
    expect(deviceName('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('Android');
    expect(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('Mac');
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows');
    expect(deviceName('Mozilla/5.0 (X11; Linux x86_64)')).toBe('Linux');
    expect(deviceName('curl/8')).toBeNull();
    expect(validTime('22:00')).toBe('22:00');
    expect(validTime('07:05')).toBe('07:05');
    expect(validTime('24:00')).toBeNull();
    expect(validTime('7:00')).toBeNull();
  });

  it('keeps one copy of each item, the first one', () => {
    expect(mergeById([{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'a', v: 3 }])).toEqual([
      { id: 'a', v: 1 },
      { id: 'b', v: 2 },
    ]);
  });

  it('picks the language from the browser when signed out', () => {
    expect(negotiateLocale(null)).toBe('pt-BR');
    expect(negotiateLocale('')).toBe('pt-BR');
    expect(negotiateLocale('es-AR,es;q=0.9')).toBe('es');
    expect(negotiateLocale('en-US,en;q=0.9')).toBe('en');
    expect(negotiateLocale('pt-PT')).toBe('pt-BR');
    expect(negotiateLocale('de-DE, fr;q=0.8')).toBe('pt-BR');
    expect(negotiateLocale('de-DE, en;q=0.8')).toBe('en');
  });

  it('lets anyone open only the sign-in, invitation and offline pages', () => {
    expect(isPublicPath('/entrar')).toBe(true);
    expect(isPublicPath('/convite/abc')).toBe(true);
    expect(isPublicPath('/offline')).toBe(true);
    expect(isPublicPath('/')).toBe(false);
    expect(isPublicPath('/entrarx')).toBe(false);
    expect(isPublicPath('/perfil')).toBe(false);
  });
});
