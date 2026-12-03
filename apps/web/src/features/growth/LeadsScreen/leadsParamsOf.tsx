import type { LeadsParams } from '../LeadsView';
import { LEAD_STAGES, type LeadStage } from '../stages';
import { type SP, one, UUID } from './shared';

export function leadsParamsOf(sp: SP): LeadsParams {
  const view = one(sp.vista);
  const owner = one(sp.dono);
  const country = one(sp.pais).toUpperCase();
  const stage = one(sp.etapa);
  return {
    view: view === 'lista' ? 'lista' : 'quadro',
    owner: owner === 'me' || owner === 'none' || UUID.test(owner) ? owner : null,
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    stage: (LEAD_STAGES as readonly string[]).includes(stage) ? (stage as LeadStage) : null,
  };
}
