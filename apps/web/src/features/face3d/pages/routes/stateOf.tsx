import type { Loaded } from '../server';
import '../pages.css';
import type { Face3dStateKind } from './shared';

/** A refusal of the API as the page's state. */
export function stateOf(r: Loaded<unknown>): Face3dStateKind | null {
  if (r.ok) return null;
  if (r.status === 404) return 'not_found';
  if (r.entitlement) return 'not_included';
  if (r.code === 'tenant_invalid') return 'no_clinic';
  return 'denied';
}
