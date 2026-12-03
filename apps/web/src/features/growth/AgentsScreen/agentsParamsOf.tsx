import { type AgentsTab } from '../AgentsView';
import { type SP, one, TABS, type AgentsParams } from './shared';

export function agentsParamsOf(sp: SP): AgentsParams {
  const tab = one(sp.aba);
  const country = one(sp.pais).toUpperCase();
  return {
    tab: (TABS as readonly string[]).includes(tab) ? (tab as AgentsTab) : 'agentes',
    country: /^[A-Z]{2}$/.test(country) ? country : null,
  };
}
