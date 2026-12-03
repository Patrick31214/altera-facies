import { requireSession, tenantSelection } from '@/lib/api/server';
import { canHere } from '@/lib/permissions';

/**
 * Server entry points of Emergency Assist: the screen itself (works offline once opened), the
 * management page and its overlays (protocols, contacts), shared by the full-page and intercepted routes.
 */
export type SearchParams = Record<string, string | string[] | undefined>;

export const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function caps() {
  const [session, sel] = await Promise.all([requireSession(), tenantSelection()]);
  const can = (k: string) => canHere(session, k, sel);
  return {
    use: can('emergency.assist.use'),
    protocolRead: can('emergency.protocol.read'),
    protocolManage: can('emergency.protocol.manage'),
    protocolApprove: can('emergency.protocol.approve'),
    contactManage: can('emergency.contact.manage'),
    settingsManage: can('emergency.settings.manage'),
    incidentRead: can('emergency.incident.read'),
  };
}
