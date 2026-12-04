import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  careAssessments,
  careCheckins,
  carePlans,
  careProtocols,
  clinicalRecords,
  conversations,
  encodeCursor,
  messages,
  patients,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { canOn, orgOf, ownScope, wide } from '../clinical/shared';
import { patientDisplayName } from '../clinical/patients';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from '../shared';
import { dbCtx, messageBody, open, userNames } from '../messaging/store';
import { createPlanForRecord, publishCare, sendCheckin, type PlanRow } from './engine';
import { zStep } from './protocols';

/**
 * The Care AI dashboard and plans (clinic side): who is being followed and on which day, the
 * alerts waiting for a person, each plan's timeline (check-ins, the patient's answers, the
 * classification and who took it), and the human controls (start, cancel, send now,
 * acknowledge, resolve). "own" = plans the person is the responsible professional of.
 */
const TAGS = ['care'];

const zPlanItem = z.object({
  id: zId(),
  patient: z.object({ id: zId(), name: z.string() }),
  protocol: z.object({ key: z.string(), name: z.string() }),
  responsible: z.object({ id: zId(), name: z.string() }),
  status: z.enum([
    'pending_signature',
    'starting',
    'active',
    'completed',
    'cancelled',
    'no_consent',
    'expired',
  ]),
  day: z.number().int(),
  procedureAt: zIso(),
  alertLevel: z.enum(['none', 'attention', 'urgent']),
  openAlerts: z.number().int(),
  lastReplyAt: zIso().nullable(),
  nextCheckinAt: zIso().nullable(),
  conversationId: zId().nullable(),
});

const dayOf = (procedureAt: Date, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - procedureAt.getTime()) / 86_400_000));

async function planItems(ctx: ActionContext, rows: PlanRow[]) {
  if (rows.length === 0) return [];
  const pts = await ctx.tx
    .select()
    .from(patients)
    .where(inArray(patients.id, [...new Set(rows.map((r) => r.patientId))]));
  const names = await userNames(
    ctx.tx,
    rows.map((r) => r.responsibleUserId),
  );
  const patientNames = new Map<string, string>();
  for (const p of pts) patientNames.set(p.id, await patientDisplayName(ctx, p));
  const now = ctx.services.now();
  return rows.map((r) => ({
    id: r.id,
    patient: { id: r.patientId, name: patientNames.get(r.patientId) ?? '' },
    protocol: { key: r.protocolSnapshot.key, name: r.protocolSnapshot.name },
    responsible: { id: r.responsibleUserId, name: names.get(r.responsibleUserId) ?? '' },
    status: r.status,
    day: dayOf(r.procedureAt, now),
    procedureAt: iso(r.procedureAt),
    alertLevel: r.alertLevel,
    openAlerts: r.openAlerts,
    lastReplyAt: isoOrNull(r.lastReplyAt),
    nextCheckinAt: isoOrNull(r.nextCheckinAt),
    conversationId: r.conversationId,
  }));
}

const ownSql = (ctx: ActionContext) =>
  wide(ctx, 'care.plan.read') ? undefined : eq(carePlans.responsibleUserId, requireActor(ctx).userId);

const zAlert = z.object({
  id: zId(),
  planId: zId(),
  patient: z.object({ id: zId(), name: z.string() }),
  level: z.enum(['ok', 'attention', 'urgent']),
  categories: z.array(z.string()),
  source: z.enum(['ai', 'rule', 'photo', 'fallback']),
  status: z.enum(['open', 'acknowledged', 'resolved']),
  day: z.number().int(),
  escalationLevel: z.number().int(),
  assignedTo: z.object({ id: zId(), name: z.string() }).nullable(),
  createdAt: zIso(),
});

export const careDashboard = defineAction({
  id: 'care.dashboard',
  method: 'GET',
  path: '/care/dashboard',
  summary: S('Painel do Care AI', 'Care AI dashboard', 'Panel de Care AI'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'care.plan.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    active: z.number().int(),
    byDay: z.array(z.object({ day: z.number().int(), count: z.number().int() })),
    alerts: z.object({ urgent: z.number().int(), attention: z.number().int() }),
    pendingSignature: z.number().int(),
    noConsent: z.number().int(),
    checkinsToday: z.object({
      scheduled: z.number().int(),
      sent: z.number().int(),
      answered: z.number().int(),
      failed: z.number().int(),
    }),
    openAlerts: z.array(zAlert),
  }),
  handler: async (ctx) => {
    const clinicId = ctx.tenant.clinicId!;
    const own = wide(ctx, 'care.plan.read')
      ? sql``
      : sql`and p.responsible_user_id = ${requireActor(ctx).userId}`;
    const counts = await ctx.tx.execute<{ status: string; day: number; n: number }>(sql`
      select p.status, greatest(0, floor(extract(epoch from (now() - p.procedure_at)) / 86400))::int as day, count(*)::int as n
      from care_plans p where p.clinic_id = ${clinicId} and p.deleted_at is null and p.status in ('active', 'starting', 'pending_signature', 'no_consent') ${own}
      group by 1, 2`);
    const active = counts.rows.filter((r) => r.status === 'active' || r.status === 'starting');
    const byDay = new Map<number, number>();
    for (const r of active) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.n);
    const today = await ctx.tx.execute<{ status: string; n: number }>(sql`
      select k.status, count(*)::int as n from care_checkins k join care_plans p on p.id = k.plan_id
      where k.clinic_id = ${clinicId} and k.deleted_at is null and k.scheduled_at >= date_trunc('day', now()) and k.scheduled_at < date_trunc('day', now()) + interval '1 day' ${own}
      group by 1`);
    const t = Object.fromEntries(today.rows.map((r) => [r.status, r.n])) as Record<string, number>;
    const alerts = await ctx.tx
      .select({ a: careAssessments, plan: carePlans })
      .from(careAssessments)
      .innerJoin(carePlans, eq(carePlans.id, careAssessments.planId))
      .where(
        and(
          eq(careAssessments.clinicId, clinicId),
          eq(careAssessments.status, 'open'),
          isNull(careAssessments.deletedAt),
          ownSql(ctx),
        ),
      )
      .orderBy(
        sql`case when ${careAssessments.level} = 'urgent' then 0 else 1 end`,
        asc(careAssessments.createdAt),
      )
      .limit(30);
    return {
      active: active.reduce((s, r) => s + r.n, 0),
      byDay: [...byDay].sort((a, b) => a[0] - b[0]).map(([day, count]) => ({ day, count })),
      alerts: {
        urgent: alerts.filter((x) => x.a.level === 'urgent').length,
        attention: alerts.filter((x) => x.a.level === 'attention').length,
      },
      pendingSignature: counts.rows
        .filter((r) => r.status === 'pending_signature')
        .reduce((s, r) => s + r.n, 0),
      noConsent: counts.rows.filter((r) => r.status === 'no_consent').reduce((s, r) => s + r.n, 0),
      checkinsToday: {
        scheduled: t.scheduled ?? 0,
        sent: t.sent ?? 0,
        answered: t.answered ?? 0,
        failed: t.failed ?? 0,
      },
      openAlerts: await alertItems(ctx, alerts),
    };
  },
});

async function alertItems(
  ctx: ActionContext,
  rows: { a: typeof careAssessments.$inferSelect; plan: PlanRow }[],
) {
  const items = await planItems(
    ctx,
    rows.map((r) => r.plan),
  );
  const names = await userNames(ctx.tx, rows.map((r) => r.a.assignedUserId ?? '').filter(Boolean));
  return rows.map(({ a, plan }, i) => ({
    id: a.id,
    planId: plan.id,
    patient: items[i]!.patient,
    level: a.level,
    categories: a.categories,
    source: a.source,
    status: a.status,
    day: dayOf(plan.procedureAt, a.createdAt),
    escalationLevel: a.escalationLevel,
    assignedTo: a.assignedUserId ? { id: a.assignedUserId, name: names.get(a.assignedUserId) ?? '' } : null,
    createdAt: iso(a.createdAt),
  }));
}

const FILTERS = ['active', 'alerts', 'pending', 'no_consent', 'finished', 'all'] as const;

export const listPlans = defineAction({
  id: 'care.plans.list',
  method: 'GET',
  path: '/care/plans',
  summary: S(
    'Acompanhamentos pós-procedimento',
    'Post-procedure follow-ups',
    'Seguimientos posprocedimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'care.plan.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, filter: z.enum(FILTERS).default('active'), patientId: zId().optional() }),
  output: z.object({ items: z.array(zPlanItem), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const status =
      input.filter === 'active'
        ? inArray(carePlans.status, ['active', 'starting'])
        : input.filter === 'alerts'
          ? sql`${carePlans.openAlerts} > 0`
          : input.filter === 'pending'
            ? eq(carePlans.status, 'pending_signature')
            : input.filter === 'no_consent'
              ? eq(carePlans.status, 'no_consent')
              : input.filter === 'finished'
                ? inArray(carePlans.status, ['completed', 'cancelled', 'expired'])
                : undefined;
    const rows = await ctx.tx
      .select()
      .from(carePlans)
      .where(
        and(
          eq(carePlans.clinicId, ctx.tenant.clinicId!),
          isNull(carePlans.deletedAt),
          status,
          ownSql(ctx),
          input.patientId ? eq(carePlans.patientId, input.patientId) : undefined,
          cursor
            ? sql`(${carePlans.procedureAt}, ${carePlans.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(carePlans.procedureAt), desc(carePlans.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await planItems(ctx, page),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.procedureAt), last.id]) : null,
    };
  },
});

async function loadPlan(ctx: ActionContext, planId: string, key: string, lock = false): Promise<PlanRow> {
  const q = ctx.tx
    .select()
    .from(carePlans)
    .where(
      and(eq(carePlans.id, planId), eq(carePlans.organizationId, orgOf(ctx)), isNull(carePlans.deletedAt)),
    );
  const [p] = lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'care_plan' } });
  if (!canOn(ctx, key, p.clinicId, p.responsibleUserId))
    throw new AppError('permission_denied', { details: { permission: key } });
  return p;
}

const zCheckin = z.object({
  id: zId(),
  stepId: z.string(),
  day: z.number().int(),
  kind: z.enum(['instructions', 'checkin']),
  scheduledAt: zIso(),
  status: z.string(),
  channel: z.string().nullable(),
  sentAt: zIso().nullable(),
  answeredAt: zIso().nullable(),
  skipReason: z.string().nullable(),
  text: z.string().nullable(),
});
const zAssessmentOut = zAlert.extend({
  explanation: z.string().nullable(),
  replyText: z.string().nullable(),
  replyMedia: z.object({ messageId: zId(), kind: z.string().nullable() }).nullable(),
  acknowledgedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  acknowledgedAt: zIso().nullable(),
  resolvedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  resolvedAt: zIso().nullable(),
  resolution: z.string().nullable(),
  model: z.string().nullable(),
});

export const getPlan = defineAction({
  id: 'care.plans.get',
  method: 'GET',
  path: '/care/plans/{planId}',
  summary: S('Um acompanhamento', 'A follow-up', 'Un seguimiento'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.plan.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ planId: zId() }),
  output: zPlanItem.extend({
    recordId: zId(),
    steps: z.array(zStep),
    checkins: z.array(zCheckin),
    assessments: z.array(zAssessmentOut),
    holdingMessage: z.string(),
    cancelReason: z.string().nullable(),
    can: z.object({ manage: z.boolean(), alerts: z.boolean() }),
  }),
  handler: async (ctx, input) => {
    const p = await loadPlan(ctx, input.planId, 'care.plan.read');
    const [item] = await planItems(ctx, [p]);
    const checkins = await ctx.tx
      .select()
      .from(careCheckins)
      .where(and(eq(careCheckins.planId, p.id), isNull(careCheckins.deletedAt)))
      .orderBy(asc(careCheckins.scheduledAt));
    const assessments = await ctx.tx
      .select()
      .from(careAssessments)
      .where(and(eq(careAssessments.planId, p.id), isNull(careAssessments.deletedAt)))
      .orderBy(desc(careAssessments.createdAt));
    const msgIds = [...checkins.map((c) => c.messageId), ...assessments.map((a) => a.messageId)].filter(
      (x): x is string => !!x,
    );
    const msgs = msgIds.length
      ? await ctx.tx.select().from(messages).where(inArray(messages.id, msgIds))
      : [];
    const names = await userNames(
      ctx.tx,
      assessments
        .flatMap((a) => [a.assignedUserId ?? '', a.acknowledgedBy ?? '', a.resolvedBy ?? ''])
        .filter(Boolean),
    );
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    const textOf = async (id: string | null) => {
      const m = id ? msgs.find((x) => x.id === id) : undefined;
      return m ? messageBody(ctx.services, m) : null;
    };
    const outCheckins = [];
    for (const c of checkins)
      outCheckins.push({
        id: c.id,
        stepId: c.stepId,
        day: c.day,
        kind: c.kind,
        scheduledAt: iso(c.scheduledAt),
        status: c.status,
        channel: c.channel,
        sentAt: isoOrNull(c.sentAt),
        answeredAt: isoOrNull(c.answeredAt),
        skipReason: c.skipReason,
        text: await textOf(c.messageId),
      });
    const outAssessments = [];
    for (const a of assessments) {
      const m = msgs.find((x) => x.id === a.messageId);
      outAssessments.push({
        id: a.id,
        planId: p.id,
        patient: item!.patient,
        level: a.level,
        categories: a.categories,
        source: a.source,
        status: a.status,
        day: dayOf(p.procedureAt, a.createdAt),
        escalationLevel: a.escalationLevel,
        assignedTo: person(a.assignedUserId),
        createdAt: iso(a.createdAt),
        explanation: await open(
          ctx.services,
          'care_assessments',
          'explanation',
          a.id,
          a.explanationCiphertext,
        ),
        replyText: await textOf(a.messageId),
        replyMedia: m && m.mediaKind ? { messageId: m.id, kind: m.mediaKind } : null,
        acknowledgedBy: person(a.acknowledgedBy),
        acknowledgedAt: isoOrNull(a.acknowledgedAt),
        resolvedBy: person(a.resolvedBy),
        resolvedAt: isoOrNull(a.resolvedAt),
        resolution: await open(ctx.services, 'care_assessments', 'resolution', a.id, a.resolutionCiphertext),
        model: a.model,
      });
    }
    return {
      ...item!,
      recordId: p.recordId,
      steps: p.protocolSnapshot.steps,
      checkins: outCheckins,
      assessments: outAssessments,
      holdingMessage: p.protocolSnapshot.holdingMessage,
      cancelReason: p.cancelReason,
      can: {
        manage: canOn(ctx, 'care.plan.manage', p.clinicId, p.responsibleUserId),
        alerts: canOn(ctx, 'care.alert.manage', p.clinicId, p.responsibleUserId),
      },
    };
  },
});

export const startPlan = defineAction({
  id: 'care.plans.start',
  method: 'POST',
  path: '/care/plans',
  summary: S(
    'Iniciar acompanhamento de um prontuário assinado',
    'Start the follow-up of a signed record',
    'Iniciar el seguimiento de una historia firmada',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'care.plan.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ recordId: zId(), protocolId: zId() }),
  output: zPlanItem,
  handler: async (ctx, input) => {
    const [r] = await ctx.tx
      .select()
      .from(clinicalRecords)
      .where(
        and(
          eq(clinicalRecords.id, input.recordId),
          eq(clinicalRecords.organizationId, orgOf(ctx)),
          isNull(clinicalRecords.deletedAt),
        ),
      );
    if (!r) throw new AppError('not_found', { details: { resource: 'record' } });
    if (!canOn(ctx, 'care.plan.manage', r.clinicId, r.professionalId))
      throw new AppError('permission_denied', { details: { permission: 'care.plan.manage' } });
    const [protocol] = await ctx.tx
      .select()
      .from(careProtocols)
      .where(
        and(
          eq(careProtocols.id, input.protocolId),
          eq(careProtocols.organizationId, orgOf(ctx)),
          isNull(careProtocols.deletedAt),
        ),
      );
    if (!protocol) throw new AppError('not_found', { details: { resource: 'care_protocol' } });
    const [existing] = await ctx.tx
      .select()
      .from(carePlans)
      .where(and(eq(carePlans.recordId, r.id), isNull(carePlans.deletedAt)));
    if (existing && !['cancelled', 'expired', 'no_consent'].includes(existing.status))
      throw new AppError('already_exists', { details: { resource: 'care_plan', planId: existing.id } });
    if (existing)
      await ctx.tx
        .update(carePlans)
        .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'restarted' })
        .where(eq(carePlans.id, existing.id));
    const plan = await createPlanForRecord(ctx, r, protocol);
    if (!plan) throw new AppError('invalid_state');
    publishCare(dbCtx(ctx), plan, 'care.plan.updated');
    await ctx.audit({
      action: 'care.plans.start',
      targetType: 'care_plan',
      targetId: plan.id,
      after: { recordId: r.id, protocol: protocol.key, status: plan.status },
    });
    return (await planItems(ctx, [plan]))[0]!;
  },
});

export const cancelPlan = defineAction({
  id: 'care.plans.cancel',
  method: 'POST',
  path: '/care/plans/{planId}/cancel',
  summary: S('Encerrar acompanhamento', 'End the follow-up', 'Finalizar el seguimiento'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.plan.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), reason: z.string().trim().min(3).max(300) }),
  output: zPlanItem,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPlan(ctx, input.planId, 'care.plan.manage', true);
    if (['completed', 'cancelled', 'expired'].includes(p.status))
      throw new AppError('invalid_state', { details: { status: p.status } });
    if (p.openAlerts > 0) throw new AppError('invalid_state', { details: { reason: 'open_alerts' } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(carePlans)
      .set({
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: actor.userId,
        cancelReason: input.reason,
        nextCheckinAt: null,
      })
      .where(eq(carePlans.id, p.id))
      .returning();
    await ctx.tx
      .update(careCheckins)
      .set({ status: 'cancelled', skipReason: 'plan_cancelled' })
      .where(and(eq(careCheckins.planId, p.id), eq(careCheckins.status, 'scheduled')));
    publishCare(dbCtx(ctx), p, 'care.plan.updated');
    await ctx.audit({
      action: 'care.plans.cancel',
      targetType: 'care_plan',
      targetId: p.id,
      reason: input.reason,
      before: { status: p.status },
    });
    return (await planItems(ctx, [row!]))[0]!;
  },
});

export const sendCheckinNow = defineAction({
  id: 'care.checkins.send',
  method: 'POST',
  path: '/care/checkins/{checkinId}/send',
  summary: S(
    'Enviar agora esta etapa do acompanhamento',
    'Send this follow-up step now',
    'Enviar ahora esta etapa del seguimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.plan.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ checkinId: zId() }),
  output: z.object({ status: z.enum(['sent', 'failed']) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [k] = await ctx.tx
      .select()
      .from(careCheckins)
      .where(
        and(
          eq(careCheckins.id, input.checkinId),
          eq(careCheckins.organizationId, orgOf(ctx)),
          isNull(careCheckins.deletedAt),
        ),
      )
      .for('update');
    if (!k) throw new AppError('not_found', { details: { resource: 'care_checkin' } });
    const p = await loadPlan(ctx, k.planId, 'care.plan.manage');
    if (p.status !== 'active') throw new AppError('invalid_state', { details: { status: p.status } });
    if (!['scheduled', 'failed', 'skipped'].includes(k.status))
      throw new AppError('invalid_state', { details: { status: k.status } });
    const status = await sendCheckin(dbCtx(ctx), p, k, actor.userId);
    publishCare(dbCtx(ctx), p, 'care.checkin.sent', { checkinId: k.id, status });
    return { status };
  },
});

async function loadAlert(ctx: ActionContext, id: string) {
  const [a] = await ctx.tx
    .select()
    .from(careAssessments)
    .where(
      and(
        eq(careAssessments.id, id),
        eq(careAssessments.organizationId, orgOf(ctx)),
        isNull(careAssessments.deletedAt),
      ),
    )
    .for('update');
  if (!a) throw new AppError('not_found', { details: { resource: 'care_alert' } });
  const p = await loadPlan(ctx, a.planId, 'care.alert.manage', true);
  return { a, p };
}

export const acknowledgeAlert = defineAction({
  id: 'care.alerts.acknowledge',
  method: 'POST',
  path: '/care/alerts/{alertId}/acknowledge',
  summary: S(
    'Assumir o alerta (eu cuido)',
    'Take the alert (I am on it)',
    'Asumir el alerta (yo me encargo)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.alert.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ alertId: zId() }),
  output: z.object({ status: z.enum(['open', 'acknowledged', 'resolved']) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { a, p } = await loadAlert(ctx, input.alertId);
    if (a.status !== 'open') return { status: a.status };
    await ctx.tx
      .update(careAssessments)
      .set({
        status: 'acknowledged',
        acknowledgedBy: actor.userId,
        acknowledgedAt: ctx.services.now(),
        assignedUserId: actor.userId,
        nextEscalationAt: null,
      })
      .where(eq(careAssessments.id, a.id));
    publishCare(dbCtx(ctx), p, 'care.assessment', { assessmentId: a.id, status: 'acknowledged' });
    return { status: 'acknowledged' as const };
  },
});

export const resolveAlert = defineAction({
  id: 'care.alerts.resolve',
  method: 'POST',
  path: '/care/alerts/{alertId}/resolve',
  summary: S(
    'Resolver o alerta (com registro do que foi feito)',
    'Resolve the alert (recording what was done)',
    'Resolver el alerta (registrando lo que se hizo)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.alert.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ alertId: zId(), note: z.string().trim().min(3).max(2000) }),
  output: z.object({ status: z.enum(['open', 'acknowledged', 'resolved']) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { a, p } = await loadAlert(ctx, input.alertId);
    if (a.status === 'resolved') throw new AppError('invalid_state', { details: { status: a.status } });
    const now = ctx.services.now();
    await ctx.tx
      .update(careAssessments)
      .set({
        status: 'resolved',
        resolvedBy: actor.userId,
        resolvedAt: now,
        acknowledgedBy: a.acknowledgedBy ?? actor.userId,
        acknowledgedAt: a.acknowledgedAt ?? now,
        nextEscalationAt: null,
        resolutionCiphertext: ctx.services.crypto.encrypt(input.note, `care_assessments.resolution:${a.id}`),
      })
      .where(eq(careAssessments.id, a.id));
    const [left] = await ctx.tx
      .select({
        n: sql<number>`count(*)::int`,
        urgent: sql<number>`count(*) filter (where level = 'urgent')::int`,
      })
      .from(careAssessments)
      .where(
        and(
          eq(careAssessments.planId, p.id),
          or(eq(careAssessments.status, 'open'), eq(careAssessments.status, 'acknowledged')),
          isNull(careAssessments.deletedAt),
        ),
      );
    await ctx.tx
      .update(carePlans)
      .set({
        openAlerts: left?.n ?? 0,
        alertLevel: (left?.n ?? 0) === 0 ? 'none' : (left?.urgent ?? 0) > 0 ? 'urgent' : 'attention',
      })
      .where(eq(carePlans.id, p.id));
    if ((left?.urgent ?? 0) === 0 && p.conversationId)
      await ctx.tx.update(conversations).set({ alert: false }).where(eq(conversations.id, p.conversationId));
    publishCare(dbCtx(ctx), p, 'care.assessment', { assessmentId: a.id, status: 'resolved' });
    await ctx.audit({
      action: 'care.alerts.resolve',
      targetType: 'care_assessment',
      targetId: a.id,
      metadata: { planId: p.id, level: a.level },
    });
    return { status: 'resolved' as const };
  },
});
