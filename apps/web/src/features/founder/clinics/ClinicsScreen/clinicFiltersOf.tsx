import { type ClinicStatusFilter } from '../ClinicsView';

export function clinicFiltersOf(sp: Record<string, string | string[] | undefined>): { q: string; status: ClinicStatusFilter } {
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 100) : '';
  const status = sp.status === 'active' || sp.status === 'suspended' || sp.status === 'deleted' ? sp.status : null;
  return { q, status };
}
