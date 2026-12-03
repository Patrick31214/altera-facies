import 'server-only';
import { cache } from 'react';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import type { Session } from '@/lib/session';
import type { AgendaCaps, AgendaScope, Resources } from './types';

/** Where a key is held for this unit: the whole unit (or wider), only the person's own records, or not at all. */
export function reachOf(session: Session, key: string, orgId: string, clinicId: string): 'wide' | 'own' | null {
  if (session.user.isFounder) return 'wide';
  const now = Date.now();
  let own = false;
  for (const g of session.grants) {
    if (g.key !== key || (g.expiresAt && new Date(g.expiresAt).getTime() <= now)) continue;
    if (g.scopeType === 'platform') return 'wide';
    if (g.scopeType === 'organization' && g.organizationId === orgId) return 'wide';
    if (g.scopeType === 'clinic' && g.clinicId === clinicId) return 'wide';
    if (g.scopeType === 'own' && g.organizationId === orgId && (g.clinicId === null || g.clinicId === clinicId)) own = true;
  }
  return own ? 'own' : null;
}

export type AgendaGate = { kind: 'ok'; scope: AgendaScope; resources: Resources } | { kind: 'no_clinic' } | { kind: 'denied' };

/** The unit, time zone, resources and what the person may do in its agenda (one per render). */
export const agendaContext = cache(async (): Promise<AgendaGate> => {
  const [session, sel] = await Promise.all([requireSession(), tenantSelection()]);
  if (!sel.orgId || !sel.clinicId) return { kind: 'no_clinic' };
  const { orgId, clinicId } = sel;
  const r = (key: string) => reachOf(session, key, orgId, clinicId);
  const read = r('agenda.appointment.read');
  if (!read) return { kind: 'denied' };
  const api = await serverApi();
  const resources = await load(api.GET('/agenda/clinics/{clinicId}/resources', { params: { path: { clinicId } } }));
  if (!resources) return { kind: 'denied' };
  const caps: AgendaCaps = {
    wide: read === 'wide',
    read: true,
    book: !!r('agenda.appointment.book'),
    cancel: !!r('agenda.appointment.cancel'),
    attendance: !!r('agenda.attendance.manage'),
    confirm: !!r('agenda.confirmation.send'),
    availability: !!r('agenda.availability.manage'),
    resources: r('agenda.resource.manage') === 'wide',
    waitlistRead: r('agenda.waitlist.read') === 'wide',
    waitlistManage: r('agenda.waitlist.manage') === 'wide',
    reminders: r('agenda.reminder.manage') === 'wide',
    patientsRead: !!r('patients.patient.read'),
  };
  const membership = session.memberships.find((m) => m.organizationId === orgId);
  const clinicName = membership?.clinics.find((c) => c.id === clinicId)?.name ?? membership?.organizationName ?? '';
  return { kind: 'ok', scope: { orgId, clinicId, clinicName, userId: session.user.id, timeZone: resources.timeZone, caps }, resources };
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string | null | undefined): v is string => !!v && UUID.test(v);
