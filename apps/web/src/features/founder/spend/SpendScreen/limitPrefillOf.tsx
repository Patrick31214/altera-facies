import { METER_KEYS } from '../meters';
import type { LimitPrefill } from '../SpendOverlays';
import { UUID } from './shared';

export function limitPrefillOf(sp: Record<string, string | string[] | undefined>): LimitPrefill {
  const s = (k: string) => (typeof sp[k] === 'string' ? (sp[k]) : '');
  const num = (k: string) => (/^\d+$/.test(s(k)) ? Number(s(k)) : null);
  return {
    scopeType: s('escopo') === 'organization' ? 'organization' : 'platform',
    organizationId: UUID.test(s('org')) ? s('org') : null,
    meterKey: s('medidor') === '*' || (METER_KEYS as readonly string[]).includes(s('medidor')) ? s('medidor') : '*',
    period: s('periodo') === 'day' ? 'day' : 'month',
    measure: s('medida') === 'amount' ? 'amount' : 'cost',
    limitCents: num('valor'),
    alertAtPct: Math.min(100, Math.max(1, num('alerta') ?? 80)),
  };
}
