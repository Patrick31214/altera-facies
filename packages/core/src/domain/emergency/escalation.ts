import { and, eq } from 'drizzle-orm';
import { emergencyIncidentEvents, emergencyIncidents, newId, withContext, type Tx } from '@af/db';
import type { Services } from '../../actions/types';
import { notify } from '../../platform/notifications';
import { clinicChannel } from '../../platform/realtime';
import { sealText } from '../clinical/crypto';
import { loadSettings } from './contacts';
import { INCIDENT_CATEGORY } from './messages';
import { displayNames, holdersAt } from './people';

/**
 * Law 10 for emergencies: nobody is left alone. When an incident starts, the first named responder of
 * the unit is called at once (or, with no rota, everyone who may respond). Every `escalationMinutes`
 * without someone taking over, the next named responder is called; finally everyone who may respond in
 * the unit. Calls stop as soon as someone takes over or the incident ends. Each call is written to the
 * timeline.
 */
export const EMERGENCY_ESCALATE_JOB = 'emergency.escalate';

type IncidentRow = typeof emergencyIncidents.$inferSelect;

export interface CallContext {
  readonly tx: Tx;
  readonly services: Services;
  afterCommit(fn: () => Promise<void>): void;
}

/** Who is called at `level` (0 = when it starts), and whether a later level exists. */
export async function responderPlan(tx: Tx, incident: IncidentRow, level: number): Promise<{ userIds: string[]; hasNext: boolean; escalationMinutes: number }> {
  const settings = await loadSettings({ tx }, incident.clinicId);
  const holders = await holdersAt(tx, incident.organizationId, incident.clinicId, 'emergency.incident.respond');
  const allowed = new Set(holders.map((h) => h.id));
  // Named responders who still may respond, in order; the person who started it is already there.
  const chain = (settings?.responderUserIds ?? []).filter((id) => allowed.has(id) && id !== incident.startedBy);
  const everyone = holders.map((h) => h.id).filter((id) => id !== incident.startedBy);
  const minutes = settings?.escalationMinutes ?? 3;
  if (chain.length === 0) return { userIds: level === 0 ? everyone : [], hasNext: false, escalationMinutes: minutes };
  if (level < chain.length) return { userIds: [chain[level]!], hasNext: true, escalationMinutes: minutes };
  if (level === chain.length) return { userIds: everyone.filter((id) => !chain.includes(id)), hasNext: false, escalationMinutes: minutes };
  return { userIds: [], hasNext: false, escalationMinutes: minutes };
}

/** Calls the responders of `level` (notification + timeline entry) and schedules the next level. */
export async function callResponders(ctx: CallContext, incident: IncidentRow, level: number): Promise<string[]> {
  const plan = await responderPlan(ctx.tx, incident, level);
  if (plan.userIds.length) {
    await notify(ctx, {
      userIds: plan.userIds,
      category: INCIDENT_CATEGORY.key,
      orgId: incident.organizationId,
      clinicId: incident.clinicId,
      title: { 'pt-BR': 'Intercorrência em andamento', en: 'Incident in progress', es: 'Incidente en curso' },
      body: { 'pt-BR': 'Você foi acionado(a). Abra para assumir o atendimento.', en: 'You have been called. Open it to take over.', es: 'Usted fue llamado(a). Ábralo para asumir la atención.' },
      link: `/emergencia/intercorrencias/${incident.id}`,
      priority: 'urgent',
      data: { incidentId: incident.id, level },
      source: { type: 'emergency_incident', id: `${incident.id}:${level}` },
    });
    const names = await displayNames(ctx.tx, plan.userIds);
    const now = ctx.services.now();
    const id = newId();
    await ctx.tx.insert(emergencyIncidentEvents).values({
      id,
      incidentId: incident.id,
      organizationId: incident.organizationId,
      kind: 'escalated',
      occurredAt: now,
      elapsedSeconds: String(Math.max(0, (now.getTime() - incident.startedAt.getTime()) / 1000).toFixed(3)),
      noteCiphertext: sealText(ctx.services.crypto, 'emergency_incident_events', 'note', id, plan.userIds.map((u) => names.get(u) ?? u).join(', ')),
      source: 'system',
    });
  }
  await ctx.tx.update(emergencyIncidents).set({ escalationLevel: level, lastEscalatedAt: ctx.services.now() }).where(eq(emergencyIncidents.id, incident.id));
  if (plan.hasNext) {
    ctx.afterCommit(async () => {
      await ctx.services.jobs.enqueue(EMERGENCY_ESCALATE_JOB, { incidentId: incident.id, level: level + 1, organizationId: incident.organizationId }, { delayMs: plan.escalationMinutes * 60_000 });
    });
  }
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(incident.organizationId, incident.clinicId, 'emergency'), { type: 'emergency.incident.escalated', data: { incidentId: incident.id, level } }));
  return plan.userIds;
}

/** The escalation job: calls the next level unless someone took over or the incident ended. */
export async function escalateIncident(services: Services, incidentId: string, level: number): Promise<{ status: 'called' | 'stopped'; userIds: string[] }> {
  const after: (() => Promise<void>)[] = [];
  const out = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [incident] = await tx.select().from(emergencyIncidents).where(and(eq(emergencyIncidents.id, incidentId))).for('update');
    if (!incident || incident.deletedAt || incident.status !== 'open' || incident.acknowledgedAt) return { status: 'stopped' as const, userIds: [] };
    // Idempotent: a level already called is not called twice.
    if (incident.escalationLevel >= level) return { status: 'stopped' as const, userIds: [] };
    const userIds = await callResponders({ tx, services, afterCommit: (fn) => after.push(fn) }, incident, level);
    return { status: 'called' as const, userIds };
  });
  for (const fn of after) await fn().catch(() => undefined);
  return out;
}
