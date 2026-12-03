import { METER_KEYS } from '../meters';
import { UUID } from './shared';

export function spendFiltersOf(sp: Record<string, string | string[] | undefined>) {
  const org = typeof sp.org === 'string' && UUID.test(sp.org) ? sp.org : null;
  const meter = typeof sp.medidor === 'string' && (METER_KEYS as readonly string[]).includes(sp.medidor) ? sp.medidor : null;
  return { organizationId: org, meterKey: meter };
}
