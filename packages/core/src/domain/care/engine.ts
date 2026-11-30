import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import {
  careCheckins,
  carePlans,
  careProtocols,
  type clinicalRecords,
  conversations,
  messages,
  newId,
  patients,
  procedures,
  recordApplications,
  treatmentSessions,
  users,
  type ProtocolSnapshot,
  type Tx,
} from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { isAppError } from '../../errors';
import { L } from '../../i18n/index';
import { notify } from '../../platform/notifications';
import { patientMessenger } from '../../platform/patient-messenger';
import { clinicChannel } from '../../platform/realtime';
import { onRecordCreated } from '../clinical/records';
import { hasConsent, patientDisplayName } from '../clinical/patients';
import { clinicInfo, loadSettings, runSystem, type DbCtx } from '../messaging/store';
import { CARE_PLAN_ISSUE, CARE_TOPIC } from './notify';

/**
 * The Care AI follow-up engine. A clinical record of a procedure with a care protocol creates a
 * plan waiting for the signature; signing the record starts it (database trigger, same
 * transaction); the worker (job `care.dispatch`, every minute — a rule a person configured)
 * checks the patient's consent, schedules the protocol's steps in the clinic's time zone, sends
 * each one through the patient messenger when it is due (metered), completes finished plans and
 * escalates alerts nobody took.
 */
export type PlanRow = typeof carePlans.$inferSelect;
export type CheckinRow = typeof careCheckins.$inferSelect;
const LATE_MS = 6 * 3_600_000;

export function publishCare(
  c: Pick<DbCtx, 'afterCommit' | 'services'>,
  plan: { organizationId: string; clinicId: string; id: string },
  type: string,
  data: Record<string, unknown> = {},
) {
  c.afterCommit(async () => {
    await c.services.realtime.publish(clinicChannel(plan.organizationId, plan.clinicId, CARE_TOPIC.topic), {
      type,
      data: { planId: plan.id, ...data },
    });
  });
}

// ── Which protocol a record follows ────────────────────────────────────────────────
export async function protocolForRecord(tx: Tx, record: typeof clinicalRecords.$inferSelect) {
  const protocols = await tx
    .select()
    .from(careProtocols)
    .where(
      and(
        eq(careProtocols.organizationId, record.organizationId),
        eq(careProtocols.active, true),
        isNull(careProtocols.deletedAt),
      ),
    );
  if (protocols.length === 0) return null;
  let procedure: { category: string; careProtocolKey: string | null } | null = null;
  if (record.sessionId) {
    const [p] = await tx
      .select({ category: procedures.category, careProtocolKey: procedures.careProtocolKey })
      .from(treatmentSessions)
      .innerJoin(procedures, eq(procedures.id, treatmentSessions.procedureId))
      .where(eq(treatmentSessions.id, record.sessionId));
    procedure = p ?? null;
  }
  // 1. The procedure names its protocol.
  if (procedure?.careProtocolKey) {
    const p = protocols.find((x) => x.key === procedure.careProtocolKey);
    if (p) return p;
  }
  // 2. The protocol covers the procedure's category.
  if (procedure) {
    const p = protocols.find((x) => x.procedureCategories.includes(procedure.category));
    if (p) return p;
  }
  // 3. The protocol covers a product kind that was applied (most specific first).
  const kinds = (
    await tx
      .selectDistinct({ kind: recordApplications.productKind })
      .from(recordApplications)
      .where(and(eq(recordApplications.recordId, record.id), isNull(recordApplications.deletedAt)))
  ).map((r) => r.kind);
  for (const order of ['filler', 'biostimulator', 'skinbooster', 'toxin', 'hyaluronidase', 'other']) {
    if (!kinds.includes(order as never)) continue;
    const p = protocols.find((x) => x.productKinds.includes(order));
    if (p) return p;
  }
  return null;
}

export function snapshotOf(p: typeof careProtocols.$inferSelect): ProtocolSnapshot {
  return {
    key: p.key,
    name: p.name,
    steps: p.steps,
    redFlagRules: p.redFlagRules,
    holdingMessage: p.holdingMessage,
    okReply: p.okReply,
    attentionReply: p.attentionReply,
    photoReply: p.photoReply,
    ackMinutes: p.ackMinutes,
    aiTriage: p.aiTriage,
  };
}

/** Creates the plan of a new record (waiting for its signature). */
export async function createPlanForRecord(
  ctx: Pick<ActionContext, 'tx' | 'services'>,
  record: typeof clinicalRecords.$inferSelect,
  protocolOverride?: typeof careProtocols.$inferSelect,
) {
  const protocol = protocolOverride ?? (await protocolForRecord(ctx.tx, record));
  if (!protocol) return null;
  let procedureAt = record.createdAt;
  if (record.sessionId) {
    const [s] = await ctx.tx
      .select({ startsAt: treatmentSessions.startsAt })
      .from(treatmentSessions)
      .where(eq(treatmentSessions.id, record.sessionId));
    if (s) procedureAt = s.startsAt;
  }
  const [plan] = await ctx.tx
    .insert(carePlans)
    .values({
      id: newId(),
      organizationId: record.organizationId,
      clinicId: record.clinicId,
      patientId: record.patientId,
      recordId: record.id,
      sessionId: record.sessionId,
      protocolId: protocol.id,
      protocolVersion: protocol.version,
      protocolSnapshot: snapshotOf(protocol),
      responsibleUserId: record.professionalId,
      status: record.status === 'signed' ? 'starting' : 'pending_signature',
      activatedAt: record.status === 'signed' ? (record.signedAt ?? ctx.services.now()) : null,
      procedureAt,
    })
    .onConflictDoNothing()
    .returning();
  return plan ?? null;
}

onRecordCreated(async (ctx, record) => {
  const plan = await createPlanForRecord(ctx, record);
  if (plan)
    await ctx.audit({
      action: 'care.plans.create',
      targetType: 'care_plan',
      targetId: plan.id,
      after: { recordId: record.id, protocol: plan.protocolSnapshot.key, status: plan.status },
    });
});

// ── Time in the clinic's zone ───────────────────────────────────────────────────────
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return (
    Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
      Number(p.second),
    ) - at.getTime()
  );
}

/** The instant of a local date (YYYY-MM-DD) and time (HH:MM) in `timeZone`. */
export function zonedInstant(date: string, hhmm: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y!, m! - 1, d, h, mi);
  const first = guess - offsetMs(new Date(guess), timeZone);
  return new Date(guess - offsetMs(new Date(first), timeZone));
}

export function localDateOf(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
};

export function scheduleOf(
  snapshot: ProtocolSnapshot,
  procedureAt: Date,
  activatedAt: Date,
  timeZone: string,
) {
  const day0 = localDateOf(procedureAt, timeZone);
  return snapshot.steps.map((s) => ({
    step: s,
    at: s.time === 'start' ? activatedAt : zonedInstant(addDays(day0, s.day), s.time, timeZone),
  }));
}

// ── Placeholders of the texts the clinic wrote ──────────────────────────────────────
export interface PlanVars {
  name: string;
  professional: string;
  clinic: string;
  emergencyPhone: string;
}

export async function planVars(c: Pick<DbCtx, 'tx' | 'services'>, plan: PlanRow): Promise<PlanVars> {
  const [p] = await c.tx.select().from(patients).where(eq(patients.id, plan.patientId));
  const full = p ? await patientDisplayName({ services: c.services } as ActionContext, p) : '';
  const [pro] = await c.tx
    .select({ name: users.displayName })
    .from(users)
    .where(eq(users.id, plan.responsibleUserId));
  const clinic = await clinicInfo(c, plan.clinicId);
  const settings = await loadSettings(c.tx, plan.organizationId, plan.clinicId);
  return {
    name: full.split(' ')[0] ?? '',
    professional: pro?.name ?? '',
    clinic: clinic?.name ?? '',
    emergencyPhone: settings.emergencyPhone ?? clinic?.phone ?? '',
  };
}

export const fillText = (text: string, v: PlanVars) =>
  text.replace(/\{(name|professional|clinic|emergencyPhone)\}/g, (_m, k: keyof PlanVars) => v[k]);

// ── Starting plans (after the signature) ─────────────────────────────────────────────
export async function startPlans(services: Services, limit = 100): Promise<number> {
  const starting = await runSystem(services, (c) =>
    c.tx
      .select()
      .from(carePlans)
      .where(and(eq(carePlans.status, 'starting'), isNull(carePlans.deletedAt)))
      .orderBy(asc(carePlans.activatedAt))
      .limit(limit),
  );
  let started = 0;
  for (const plan of starting) {
    const outcome = await runSystem(services, async (c) => {
      const [p] = await c.tx.select().from(carePlans).where(eq(carePlans.id, plan.id)).for('update');
      if (!p || p.status !== 'starting') return null;
      const now = services.now();
      if (!(await hasConsent(c, p.organizationId, p.patientId, 'care_followup', now))) {
        await c.tx
          .update(carePlans)
          .set({ status: 'no_consent', materializedAt: now })
          .where(eq(carePlans.id, p.id));
        await notify(c, {
          userIds: [p.responsibleUserId],
          category: CARE_PLAN_ISSUE.key,
          orgId: p.organizationId,
          clinicId: p.clinicId,
          title: L(
            'Acompanhamento não iniciado: falta o consentimento do paciente',
            'Follow-up not started: the patient’s consent is missing',
            'Seguimiento no iniciado: falta el consentimiento del paciente',
          ),
          link: `/cuidados/${p.id}`,
          source: { type: 'care_plan_no_consent', id: p.id },
        });
        publishCare(c, p, 'care.plan.updated');
        return 'no_consent';
      }
      const tz = (await clinicInfo(c, p.clinicId))?.timeZone ?? 'America/Sao_Paulo';
      const schedule = scheduleOf(p.protocolSnapshot, p.procedureAt, p.activatedAt ?? now, tz);
      let pending = 0;
      for (const { step, at } of schedule) {
        const late = step.time !== 'start' && at.getTime() < now.getTime() - LATE_MS;
        if (!late) pending++;
        await c.tx
          .insert(careCheckins)
          .values({
            id: newId(),
            organizationId: p.organizationId,
            clinicId: p.clinicId,
            planId: p.id,
            stepId: step.id,
            day: step.day,
            kind: step.kind,
            scheduledAt: at,
            status: late ? 'skipped' : 'scheduled',
            skipReason: late ? 'signed_late' : null,
          })
          .onConflictDoNothing();
      }
      const next =
        schedule
          .filter((s) => s.at.getTime() >= now.getTime() - LATE_MS || s.step.time === 'start')
          .map((s) => s.at)
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
      const status = pending === 0 ? 'expired' : 'active';
      await c.tx
        .update(carePlans)
        .set({
          status,
          materializedAt: now,
          nextCheckinAt: next,
          completedAt: status === 'expired' ? now : null,
        })
        .where(eq(carePlans.id, p.id));
      publishCare(c, p, 'care.plan.updated');
      return status;
    });
    if (outcome) {
      started++;
      await auditDetached(services, {
        action: 'care.plans.start',
        outcome: 'success',
        actorType: 'system',
        organizationId: plan.organizationId,
        clinicId: plan.clinicId,
        targetType: 'care_plan',
        targetId: plan.id,
        after: { status: outcome },
      });
    }
  }
  return started;
}

// ── Sending what is due ─────────────────────────────────────────────────────────────
/** Sends one check-in through the patient messenger (WhatsApp → e-mail → portal). */
export async function sendCheckin(
  c: DbCtx,
  plan: PlanRow,
  checkin: CheckinRow,
  actorUserId: string | null,
): Promise<'sent' | 'failed'> {
  const step = plan.protocolSnapshot.steps.find((s) => s.id === checkin.stepId);
  if (!step) {
    await c.tx
      .update(careCheckins)
      .set({ status: 'cancelled', skipReason: 'step_removed' })
      .where(eq(careCheckins.id, checkin.id));
    return 'failed';
  }
  const vars = await planVars(c, plan);
  const text =
    fillText(step.text, vars) + (step.quickReplies.length ? `\n\n${step.quickReplies.join(' · ')}` : '');
  try {
    const sent = await patientMessenger().send(c, {
      orgId: plan.organizationId,
      clinicId: plan.clinicId,
      patientId: plan.patientId,
      purpose: 'care_followup',
      text,
      template: step.templateKey ? { key: step.templateKey, params: [vars.name, vars.clinic] } : null,
      portalLink: `/cuidados/${plan.id}`,
      source: { type: 'care_checkin', id: checkin.id },
      actorUserId,
    });
    await c.tx
      .update(careCheckins)
      .set({
        status: 'sent',
        sentAt: c.services.now(),
        messageId: sent.messageId,
        channel: sent.channel,
        attempts: sql`${careCheckins.attempts} + 1`,
      })
      .where(eq(careCheckins.id, checkin.id));
    const [m] = await c.tx
      .select({ conversationId: messages.conversationId })
      .from(messages)
      .where(eq(messages.id, sent.messageId));
    if (m) {
      await c.tx
        .update(conversations)
        .set({ carePlanId: plan.id })
        .where(eq(conversations.id, m.conversationId));
      if (!plan.conversationId)
        await c.tx
          .update(carePlans)
          .set({ conversationId: m.conversationId })
          .where(eq(carePlans.id, plan.id));
    }
    return 'sent';
  } catch (error) {
    if (!isAppError(error)) throw error;
    await c.tx
      .update(careCheckins)
      .set({ status: 'failed', skipReason: error.code, attempts: sql`${careCheckins.attempts} + 1` })
      .where(eq(careCheckins.id, checkin.id));
    await notify(c, {
      userIds: [plan.responsibleUserId],
      category: CARE_PLAN_ISSUE.key,
      orgId: plan.organizationId,
      clinicId: plan.clinicId,
      title: L(
        'Não foi possível enviar o acompanhamento do dia {day}',
        'Could not send the day {day} follow-up',
        'No se pudo enviar el seguimiento del día {day}',
      ),
      params: { day: checkin.day },
      link: `/cuidados/${plan.id}`,
      source: { type: 'care_checkin_failed', id: checkin.id },
    });
    return 'failed';
  }
}

export async function dispatchDue(
  services: Services,
  limit = 200,
): Promise<{ sent: number; failed: number }> {
  const now = services.now();
  const due = await runSystem(services, (c) =>
    c.tx
      .select({ checkin: careCheckins, plan: carePlans })
      .from(careCheckins)
      .innerJoin(carePlans, eq(carePlans.id, careCheckins.planId))
      .where(
        and(
          eq(careCheckins.status, 'scheduled'),
          lte(careCheckins.scheduledAt, now),
          isNull(careCheckins.deletedAt),
          eq(carePlans.status, 'active'),
        ),
      )
      .orderBy(asc(careCheckins.scheduledAt))
      .limit(limit),
  );
  const out = { sent: 0, failed: 0 };
  for (const { checkin, plan } of due) {
    const r = await runSystem(services, async (c) => {
      const [locked] = await c.tx
        .select()
        .from(careCheckins)
        .where(eq(careCheckins.id, checkin.id))
        .for('update');
      if (!locked || locked.status !== 'scheduled') return null;
      const result = await sendCheckin(c, plan, locked, null);
      const [next] = await c.tx
        .select({ at: careCheckins.scheduledAt })
        .from(careCheckins)
        .where(
          and(
            eq(careCheckins.planId, plan.id),
            eq(careCheckins.status, 'scheduled'),
            isNull(careCheckins.deletedAt),
          ),
        )
        .orderBy(asc(careCheckins.scheduledAt))
        .limit(1);
      await c.tx
        .update(carePlans)
        .set({ nextCheckinAt: next?.at ?? null })
        .where(eq(carePlans.id, plan.id));
      publishCare(c, plan, 'care.checkin.sent', { checkinId: checkin.id, status: result });
      return result;
    });
    if (r) {
      out[r]++;
      await auditDetached(services, {
        action: 'care.checkin.send',
        outcome: r === 'sent' ? 'success' : 'failure',
        actorType: 'system',
        organizationId: plan.organizationId,
        clinicId: plan.clinicId,
        targetType: 'care_checkin',
        targetId: checkin.id,
        metadata: { planId: plan.id, day: checkin.day },
      });
    }
  }
  return out;
}

/** Plans whose steps are all done and whose last step is a day old are completed. */
export async function completePlans(services: Services): Promise<number> {
  const rows = await runSystem(services, (c) =>
    c.tx.execute<{ id: string; organization_id: string; clinic_id: string }>(sql`
      update care_plans p set status = 'completed', completed_at = now(), next_checkin_at = null
      where p.status = 'active' and p.deleted_at is null and p.open_alerts = 0
        and not exists (select 1 from care_checkins k where k.plan_id = p.id and k.status in ('scheduled', 'sending') and k.deleted_at is null)
        and coalesce((select max(k.scheduled_at) from care_checkins k where k.plan_id = p.id and k.deleted_at is null), p.activated_at) < now() - interval '24 hours'
      returning p.id, p.organization_id, p.clinic_id`),
  );
  for (const r of rows.rows)
    await auditDetached(services, {
      action: 'care.plans.complete',
      outcome: 'success',
      actorType: 'system',
      organizationId: r.organization_id,
      clinicId: r.clinic_id,
      targetType: 'care_plan',
      targetId: r.id,
    });
  return rows.rows.length;
}
