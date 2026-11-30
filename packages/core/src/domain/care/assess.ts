import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  careAssessments,
  careCheckins,
  carePlans,
  conversations,
  messages,
  messagingContacts,
  newId,
  procedures,
  treatmentSessions,
  withContext,
  type CareLevel,
} from '@af/db';
import type { Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { maskText } from '../../ai/minimise';
import { isAppError } from '../../errors';
import { L } from '../../i18n/index';
import { defineBriefingSource } from '../../platform/briefing';
import { notify } from '../../platform/notifications';
import { fold } from '../clinical/crypto';
import { callStructured } from '../messaging/ai-call';
import { onInboundMessage } from '../messaging/inbound';
import { queueOutbound } from '../messaging/send';
import {
  holders,
  loadSettings,
  messageBody,
  runSystem,
  seal,
  userNames,
  type DbCtx,
  type MessageRow,
} from '../messaging/store';
import { fillText, planVars, publishCare, type PlanRow } from './engine';
import { CARE_ESCALATED, CARE_REPLY, RED_FLAG } from './notify';
import { RED_FLAG_CATEGORIES } from './protocols';

/**
 * Patient replies during a follow-up. The AI never diagnoses: it classifies the reply (ok,
 * attention, urgent) with categories and a short explanation for the professional, from a
 * minimised prompt (no identifiers, no names: procedure, day and the masked words only). Words
 * the clinic configured as red flags escalate immediately, even without the AI. Urgent replies
 * go at once to the named responsible professional (urgent notification, bypassing quiet hours),
 * then up the escalation chain until someone takes them; the patient receives the clinic's
 * pre-approved holding message with its emergency contact. The AI never writes to the patient.
 */
export const ASSESS_JOB = 'care.assess';
const ATTENTION_ESCALATION_MIN = 120;

/** The red-flag rules a person configured, matched on the folded text (word boundaries). */
export function matchRedFlags(plan: Pick<PlanRow, 'protocolSnapshot'>, text: string): string[] {
  const t = ` ${fold(text)} `;
  const hits = new Set<string>();
  for (const rule of plan.protocolSnapshot.redFlagRules) {
    if (rule.keywords.some((k) => fold(k).length >= 2 && t.includes(` ${fold(k)} `))) hits.add(rule.category);
  }
  return [...hits];
}

async function activePlanFor(
  c: DbCtx,
  conv: { clinicId: string; patientId: string | null; carePlanId: string | null },
): Promise<PlanRow | null> {
  if (!conv.patientId) return null;
  const [plan] = await c.tx
    .select()
    .from(carePlans)
    .where(
      and(
        eq(carePlans.patientId, conv.patientId),
        eq(carePlans.clinicId, conv.clinicId),
        inArray(carePlans.status, ['active', 'starting']),
        isNull(carePlans.deletedAt),
      ),
    )
    .orderBy(desc(carePlans.procedureAt))
    .limit(1);
  return plan ?? null;
}

/** Inbound messages of a patient under follow-up become care replies. */
onInboundMessage(async (c, conv, message) => {
  if (message.kind === 'reaction' || message.kind === 'unsupported') return;
  const plan = await activePlanFor(c, conv);
  if (!plan) return;
  await handleReply(c, plan, conv.id, message, await messageBody(c.services, message));
});

export async function handleReply(
  c: DbCtx,
  plan: PlanRow,
  conversationId: string,
  message: MessageRow,
  text: string | null,
): Promise<void> {
  const now = c.services.now();
  await c.tx.update(conversations).set({ carePlanId: plan.id }).where(eq(conversations.id, conversationId));
  await c.tx
    .update(carePlans)
    .set({ lastReplyAt: now, conversationId: plan.conversationId ?? conversationId })
    .where(eq(carePlans.id, plan.id));
  const [last] = await c.tx
    .select()
    .from(careCheckins)
    .where(and(eq(careCheckins.planId, plan.id), eq(careCheckins.status, 'sent')))
    .orderBy(desc(careCheckins.sentAt))
    .limit(1);
  if (last)
    await c.tx
      .update(careCheckins)
      .set({ status: 'answered', answeredAt: now })
      .where(eq(careCheckins.id, last.id));
  if (message.kind === 'media' || (message.mediaKind && message.mediaKind !== 'audio')) {
    await recordAssessment(c, plan, {
      message,
      checkinId: last?.id ?? null,
      level: 'attention',
      categories: [],
      source: 'photo',
      explanation: null,
      model: null,
      costCents: 0,
      reply: 'photo',
    });
    return;
  }
  const flags = text ? matchRedFlags(plan, text) : [];
  if (flags.length) {
    await recordAssessment(c, plan, {
      message,
      checkinId: last?.id ?? null,
      level: 'urgent',
      categories: flags,
      source: 'rule',
      explanation: null,
      model: null,
      costCents: 0,
      reply: 'holding',
    });
    return;
  }
  // The AI classifies in the worker (metered, under the Founder's limits).
  c.afterCommit(async () => {
    await c.services.jobs.enqueue(ASSESS_JOB, { messageId: message.id, planId: plan.id });
  });
}

interface AssessmentInput {
  message: MessageRow | null;
  checkinId: string | null;
  level: CareLevel;
  categories: string[];
  source: 'ai' | 'rule' | 'photo' | 'fallback';
  explanation: string | null;
  model: string | null;
  costCents: number;
  reply: 'ok' | 'attention' | 'holding' | 'photo';
}

/** Stores the assessment, answers the patient with the pre-approved text, notifies and starts the escalation clock. */
export async function recordAssessment(c: DbCtx, plan: PlanRow, a: AssessmentInput) {
  const now = c.services.now();
  const id = newId();
  const open = a.level !== 'ok';
  const [row] = await c.tx
    .insert(careAssessments)
    .values({
      id,
      organizationId: plan.organizationId,
      clinicId: plan.clinicId,
      planId: plan.id,
      patientId: plan.patientId,
      messageId: a.message?.id ?? null,
      checkinId: a.checkinId,
      level: a.level,
      categories: a.categories,
      source: a.source,
      explanationCiphertext: a.explanation
        ? seal(c.services, 'care_assessments', 'explanation', id, a.explanation)
        : null,
      model: a.model,
      costCents: a.costCents,
      status: open ? 'open' : 'resolved',
      assignedUserId: plan.responsibleUserId,
      resolvedAt: open ? null : now,
      nextEscalationAt:
        a.level === 'urgent'
          ? new Date(now.getTime() + plan.protocolSnapshot.ackMinutes * 60_000)
          : a.level === 'attention'
            ? new Date(now.getTime() + ATTENTION_ESCALATION_MIN * 60_000)
            : null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return null;
  if (open) {
    await c.tx
      .update(carePlans)
      .set({
        openAlerts: sql`${carePlans.openAlerts} + 1`,
        alertLevel:
          a.level === 'urgent'
            ? 'urgent'
            : sql`case when ${carePlans.alertLevel} = 'urgent' then 'urgent' else 'attention' end`,
      })
      .where(eq(carePlans.id, plan.id));
    const convId = plan.conversationId ?? a.message?.conversationId ?? null;
    if (a.level === 'urgent' && convId)
      await c.tx.update(conversations).set({ alert: true }).where(eq(conversations.id, convId));
  }
  // The patient's answer: always a text a person wrote and approved.
  const vars = await planVars(c, plan);
  const snap = plan.protocolSnapshot;
  const text = fillText(
    a.reply === 'holding'
      ? snap.holdingMessage
      : a.reply === 'photo'
        ? snap.photoReply
        : a.reply === 'attention'
          ? snap.attentionReply
          : snap.okReply,
    vars,
  );
  if (a.message) {
    const [conv] = await c.tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, a.message.conversationId));
    const [contact] = conv
      ? await c.tx.select().from(messagingContacts).where(eq(messagingContacts.id, conv.contactId))
      : [];
    if (conv && contact) {
      try {
        const out = await queueOutbound(c, {
          conversation: conv,
          contact,
          text,
          authorType: 'care_ai',
          authorUserId: null,
          purpose: 'care_followup',
          autoRule: `care:${a.reply}`,
          preferredChannel: a.message.channel === 'portal' ? 'portal' : null,
          answers: a.level === 'ok',
          source: { type: 'care_assessment', id },
        });
        if (a.level === 'urgent')
          await c.tx
            .update(careAssessments)
            .set({ holdingMessageId: out.message.id })
            .where(eq(careAssessments.id, id));
      } catch (error) {
        if (!isAppError(error)) throw error;
      }
    }
  }
  const link = `/cuidados/${plan.id}?alerta=${id}`;
  if (a.level === 'urgent') {
    await notify(c, {
      userIds: [plan.responsibleUserId],
      category: RED_FLAG.key,
      orgId: plan.organizationId,
      clinicId: plan.clinicId,
      title: L(
        'Sinal de alerta em um paciente acompanhado',
        'Warning sign in a followed-up patient',
        'Señal de alerta en un paciente en seguimiento',
      ),
      body: L(
        'Abra agora: o paciente recebeu a orientação de contato imediato com a clínica.',
        'Open now: the patient was told to contact the clinic immediately.',
        'Abra ahora: el paciente recibió la indicación de contactar a la clínica de inmediato.',
      ),
      link,
      priority: 'urgent',
      topic: `care:${plan.id}`,
      source: { type: 'care_assessment', id },
    });
  } else if (a.level === 'attention') {
    await notify(c, {
      userIds: [plan.responsibleUserId],
      category: CARE_REPLY.key,
      orgId: plan.organizationId,
      clinicId: plan.clinicId,
      title:
        a.source === 'photo'
          ? L(
              'Nova foto de um paciente acompanhado',
              'New photo from a followed-up patient',
              'Nueva foto de un paciente en seguimiento',
            )
          : L(
              'Resposta de paciente para revisar',
              'Patient answer to review',
              'Respuesta de paciente para revisar',
            ),
      link,
      topic: `care:${plan.id}`,
      source: { type: 'care_assessment', id },
    });
  }
  publishCare(c, plan, 'care.assessment', { assessmentId: id, level: a.level });
  c.afterCommit(() =>
    auditDetached(c.services, {
      action: 'care.assessment.create',
      outcome: 'success',
      actorType: a.source === 'ai' ? 'ai' : 'system',
      organizationId: plan.organizationId,
      clinicId: plan.clinicId,
      targetType: 'care_assessment',
      targetId: id,
      after: { planId: plan.id, level: a.level, categories: a.categories, source: a.source, model: a.model },
    }),
  );
  return row;
}

// ── AI triage (job `care.assess`) ───────────────────────────────────────────────────
const zAssessment = z.object({
  level: z.enum(['ok', 'attention', 'urgent']),
  categories: z.array(z.enum(RED_FLAG_CATEGORIES)).max(6).default([]),
  explanation: z.string().trim().min(3).max(800),
});

const SYSTEM = [
  'You triage a patient’s message during the follow-up of a facial-aesthetics procedure (days 0 to 5). You do NOT diagnose and you never write to the patient.',
  'Classify the message: "urgent" for any possible sign of vascular occlusion (paleness, blanching, livedo/reticular or purple-blue patches, cold skin, blisters, visual changes), infection (pus, fever, spreading redness, heat), allergic reaction (difficulty breathing, swelling of tongue or throat, hives), severe or worsening pain, or neurological signs (double vision, drooping eyelid, difficulty swallowing or speaking); "attention" for anything unusual or unclear, questions, or mild symptoms beyond the expected; "ok" only when the patient clearly reports doing well or expected mild effects.',
  'When in doubt between two levels, choose the more serious one.',
  'Explain in one or two short sentences in Brazilian Portuguese for the professional what in the message led to the level. Always answer by calling report_assessment.',
].join('\n');

const TOOL = {
  name: 'report_assessment',
  description: 'The triage of the patient’s message for the responsible professional.',
  input_schema: z.toJSONSchema(zAssessment, { io: 'input' }) as { type: 'object' },
};

export async function assessReply(
  services: Services,
  messageId: string,
  planId: string,
): Promise<{ level: CareLevel; source: string } | null> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [m] = await tx.select().from(messages).where(eq(messages.id, messageId));
    const [plan] = await tx.select().from(carePlans).where(eq(carePlans.id, planId));
    const [done] = await tx
      .select({ id: careAssessments.id })
      .from(careAssessments)
      .where(eq(careAssessments.messageId, messageId));
    const [proc] = plan?.sessionId
      ? await tx
          .select({ name: procedures.name, category: procedures.category })
          .from(treatmentSessions)
          .innerJoin(procedures, eq(procedures.id, treatmentSessions.procedureId))
          .where(eq(treatmentSessions.id, plan.sessionId))
      : [];
    return m && plan && !done ? { m, plan, proc: proc ?? null } : null;
  });
  if (!loaded) return null;
  const { m, plan, proc } = loaded;
  const text = (await messageBody(services, m)) ?? '';
  const day = Math.max(0, Math.floor((services.now().getTime() - plan.procedureAt.getTime()) / 86_400_000));
  let result: AssessmentInput;
  const base = { message: m, checkinId: null };
  if (!plan.protocolSnapshot.aiTriage) {
    result = {
      ...base,
      level: 'attention',
      categories: [],
      source: 'fallback',
      explanation: null,
      model: null,
      costCents: 0,
      reply: 'attention',
    };
  } else {
    try {
      // Minimised: no names or identifiers, only what triage needs.
      const prompt = `<procedure>${proc ? `${proc.category}: ${maskText(proc.name)}` : plan.protocolSnapshot.name}</procedure>\n<day_after_procedure>${day}</day_after_procedure>\n<patient_message>${maskText(text).slice(0, 2000)}</patient_message>`;
      const out = await callStructured(services, {
        orgId: plan.organizationId,
        clinicId: plan.clinicId,
        actorUserId: null,
        key: `care:${m.id}`,
        system: SYSTEM,
        user: prompt,
        tool: TOOL,
        maxTokens: 800,
      });
      const parsed = zAssessment.safeParse(out.input);
      result = parsed.success
        ? {
            ...base,
            level: parsed.data.level,
            categories: parsed.data.categories,
            source: 'ai',
            explanation: parsed.data.explanation,
            model: out.model,
            costCents: out.costCents,
            reply: parsed.data.level === 'urgent' ? 'holding' : parsed.data.level,
          }
        : {
            ...base,
            level: 'attention',
            categories: [],
            source: 'fallback',
            explanation: null,
            model: out.model,
            costCents: out.costCents,
            reply: 'attention',
          };
    } catch (error) {
      // AI unavailable, paused or over the limit: a person reviews the reply (never left unanswered).
      if (!isAppError(error)) throw error;
      result = {
        ...base,
        level: 'attention',
        categories: [],
        source: 'fallback',
        explanation: null,
        model: null,
        costCents: 0,
        reply: 'attention',
      };
    }
  }
  await runSystem(services, async (c) => {
    const [fresh] = await c.tx.select().from(carePlans).where(eq(carePlans.id, plan.id));
    await recordAssessment(c, fresh!, result);
  });
  return { level: result.level, source: result.source };
}

// ── Escalation of alerts nobody took ─────────────────────────────────────────────────
export async function escalateAlerts(services: Services, limit = 200): Promise<number> {
  const now = services.now();
  const due = await runSystem(services, (c) =>
    c.tx
      .select({ a: careAssessments, plan: carePlans })
      .from(careAssessments)
      .innerJoin(carePlans, eq(carePlans.id, careAssessments.planId))
      .where(
        and(
          eq(careAssessments.status, 'open'),
          lte(careAssessments.nextEscalationAt, now),
          isNull(careAssessments.deletedAt),
        ),
      )
      .orderBy(asc(careAssessments.nextEscalationAt))
      .limit(limit),
  );
  let n = 0;
  for (const { a, plan } of due) {
    const level = a.escalationLevel + 1;
    const settings = await runSystem(services, (c) => loadSettings(c.tx, plan.organizationId, plan.clinicId));
    let people =
      level === 1
        ? [
            ...settings.escalationUserIds,
            ...(await holders(services, 'care.alert.manage', plan.organizationId, plan.clinicId)),
          ]
        : await holders(services, 'care.alert.manage', plan.organizationId, null, { orgWide: true });
    people = [...new Set(people)].filter((u) => u !== plan.responsibleUserId || level > 1);
    if (people.length === 0)
      people = await holders(services, 'messaging.settings.manage', plan.organizationId, null, {
        orgWide: true,
      });
    const minutes = Math.max(1, Math.round((now.getTime() - a.createdAt.getTime()) / 60_000));
    const done = await runSystem(services, async (c) => {
      const [locked] = await c.tx
        .select()
        .from(careAssessments)
        .where(eq(careAssessments.id, a.id))
        .for('update');
      if (!locked || locked.status !== 'open' || locked.escalationLevel !== a.escalationLevel) return false;
      const interval =
        (a.level === 'urgent' ? plan.protocolSnapshot.ackMinutes : ATTENTION_ESCALATION_MIN) * 60_000;
      await c.tx
        .update(careAssessments)
        .set({
          escalationLevel: level,
          escalatedAt: now,
          nextEscalationAt: level >= 2 ? null : new Date(now.getTime() + interval),
        })
        .where(eq(careAssessments.id, a.id));
      const names = await userNames(c.tx, [plan.responsibleUserId]);
      await notify(c, {
        userIds: people,
        category: a.level === 'urgent' ? CARE_ESCALATED.key : CARE_REPLY.key,
        orgId: plan.organizationId,
        clinicId: plan.clinicId,
        title:
          a.level === 'urgent'
            ? L(
                'Alerta sem resposta há {minutes} min — encaminhado a você',
                'Alert unanswered for {minutes} min — forwarded to you',
                'Alerta sin respuesta hace {minutes} min — reenviado a usted',
              )
            : L(
                'Resposta de paciente aguardando revisão há {minutes} min',
                'Patient answer waiting for review for {minutes} min',
                'Respuesta de paciente esperando revisión hace {minutes} min',
              ),
        body: L(
          'Responsável: {professional}.',
          'Responsible: {professional}.',
          'Responsable: {professional}.',
        ),
        params: { minutes, professional: names.get(plan.responsibleUserId) ?? '' },
        link: `/cuidados/${plan.id}?alerta=${a.id}`,
        priority: a.level === 'urgent' ? 'urgent' : 'high',
        topic: `care:${plan.id}`,
        source: { type: 'care_escalation', id: `${a.id}:${level}` },
      });
      publishCare(c, plan, 'care.assessment', { assessmentId: a.id, escalationLevel: level });
      return true;
    });
    if (done) {
      n++;
      await auditDetached(services, {
        action: 'care.alert.escalate',
        outcome: 'success',
        actorType: 'system',
        organizationId: plan.organizationId,
        clinicId: plan.clinicId,
        targetType: 'care_assessment',
        targetId: a.id,
        after: { level, notified: people },
      });
    }
  }
  return n;
}

/** Daily Briefing: open Care AI alerts (urgent first) and plans that could not start. */
defineBriefingSource({
  key: 'care',
  permission: 'care.plan.read',
  order: 10,
  async load(ctx, scope) {
    const alerts = await ctx.tx
      .select({
        id: careAssessments.id,
        planId: careAssessments.planId,
        level: careAssessments.level,
        createdAt: careAssessments.createdAt,
        patientId: careAssessments.patientId,
        procedureAt: carePlans.procedureAt,
        responsible: carePlans.responsibleUserId,
      })
      .from(careAssessments)
      .innerJoin(carePlans, eq(carePlans.id, careAssessments.planId))
      .where(
        and(
          eq(careAssessments.clinicId, scope.clinicId),
          eq(careAssessments.status, 'open'),
          isNull(careAssessments.deletedAt),
        ),
      )
      .orderBy(
        sql`case when ${careAssessments.level} = 'urgent' then 0 else 1 end`,
        asc(careAssessments.createdAt),
      )
      .limit(20);
    const blocked = await ctx.tx
      .select({ id: carePlans.id, patientId: carePlans.patientId, at: carePlans.materializedAt })
      .from(carePlans)
      .where(
        and(
          eq(carePlans.clinicId, scope.clinicId),
          eq(carePlans.status, 'no_consent'),
          isNull(carePlans.deletedAt),
        ),
      )
      .limit(10);
    const now = ctx.services.now().getTime();
    const names = await userNames(
      ctx.tx,
      alerts.map((a) => a.responsible),
    );
    return [
      ...alerts.map((a) => ({
        id: a.id,
        kind: a.level === 'urgent' ? 'care.red_flag' : 'care.attention',
        severity: a.level === 'urgent' ? ('urgent' as const) : ('attention' as const),
        params: {
          day: Math.max(0, Math.floor((a.createdAt.getTime() - a.procedureAt.getTime()) / 86_400_000)),
          hours: Math.max(0, Math.round((now - a.createdAt.getTime()) / 3_600_000)),
          professional: names.get(a.responsible) ?? '',
        },
        href: `/cuidados/${a.planId}?alerta=${a.id}`,
        at: a.createdAt.toISOString(),
        patientId: a.patientId,
      })),
      ...blocked.map((b) => ({
        id: b.id,
        kind: 'care.no_consent',
        severity: 'attention' as const,
        params: {},
        href: `/cuidados/${b.id}`,
        at: b.at?.toISOString() ?? null,
        patientId: b.patientId,
      })),
    ];
  },
});
