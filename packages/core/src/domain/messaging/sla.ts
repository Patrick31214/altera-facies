import { and, asc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { conversations } from '@af/db';
import type { Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { L } from '../../i18n/index';
import { defineBriefingSource } from '../../platform/briefing';
import { notify } from '../../platform/notifications';
import { SLA_ESCALATED } from './notify';
import { holders, loadSettings, runSystem, systemMessage, userNames } from './store';

/**
 * Law 10: nobody is left unanswered. Every unanswered conversation has an SLA timer; the worker
 * (job `messaging.sla_check`, every minute) escalates when it runs out:
 * 1. the owner (or the inbox team when nobody owns it) is reminded;
 * 2. the clinic's named escalation contacts (the manager) — or the unit's managers;
 * 3. the organization's managers.
 * Each step is notified, written in the conversation's timeline and audited.
 */
export async function escalateOverdue(services: Services, limit = 200): Promise<number> {
  const now = services.now();
  const due = await runSystem(services, (c) =>
    c.tx
      .select()
      .from(conversations)
      .where(
        and(
          isNotNull(conversations.awaitingSince),
          lte(conversations.slaDueAt, now),
          sql`${conversations.escalationLevel} < 3`,
          isNull(conversations.deletedAt),
        ),
      )
      .orderBy(asc(conversations.slaDueAt))
      .limit(limit),
  );
  let n = 0;
  for (const conv of due) {
    const settings = await runSystem(services, (c) => loadSettings(c.tx, conv.organizationId, conv.clinicId));
    const level = conv.escalationLevel + 1;
    let people: string[];
    if (level === 1)
      people = conv.assignedTo
        ? [conv.assignedTo]
        : await holders(services, 'messaging.conversation.reply', conv.organizationId, conv.clinicId);
    else if (level === 2)
      people = settings.escalationUserIds.length
        ? settings.escalationUserIds
        : await holders(services, 'messaging.conversation.assign', conv.organizationId, conv.clinicId);
    else
      people = await holders(services, 'messaging.settings.manage', conv.organizationId, null, {
        orgWide: true,
      });
    if (people.length === 0)
      people = await holders(services, 'messaging.settings.manage', conv.organizationId, null, {
        orgWide: true,
      });
    const waitedMin = Math.max(1, Math.round((now.getTime() - conv.awaitingSince!.getTime()) / 60_000));
    const escalated = await runSystem(services, async (c) => {
      const [locked] = await c.tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conv.id))
        .for('update');
      if (!locked || !locked.awaitingSince || locked.escalationLevel !== conv.escalationLevel) return false;
      await c.tx
        .update(conversations)
        .set({
          escalationLevel: level,
          lastEscalatedAt: now,
          slaDueAt: new Date(now.getTime() + settings.slaEscalationMinutes * 60_000),
        })
        .where(eq(conversations.id, conv.id));
      const names = await userNames(c.tx, people);
      await systemMessage(c, locked, 'escalated', {
        level,
        minutes: waitedMin,
        to: [...names.values()].join(', ') || null,
      });
      await notify(c, {
        userIds: people,
        category: SLA_ESCALATED.key,
        orgId: conv.organizationId,
        clinicId: conv.clinicId,
        title: L(
          'Paciente sem resposta há {minutes} min',
          'Patient without an answer for {minutes} min',
          'Paciente sin respuesta hace {minutes} min',
        ),
        body:
          level === 1
            ? L(
                'Responda ou passe a conversa para alguém da equipe.',
                'Answer or hand the conversation to someone on the team.',
                'Responda o pase la conversación a alguien del equipo.',
              )
            : L(
                'A conversa foi escalada para você.',
                'The conversation was escalated to you.',
                'La conversación se le escaló.',
              ),
        params: { minutes: waitedMin },
        link: `/mensagens/${conv.id}`,
        priority: level >= 2 ? 'urgent' : 'high',
        topic: `conversation:${conv.id}`,
        source: {
          type: 'conversation_escalation',
          id: `${conv.id}:${conv.awaitingSince!.getTime()}:${level}`,
        },
      });
      return true;
    });
    if (escalated) {
      n++;
      await auditDetached(services, {
        action: 'messaging.conversation.escalate',
        outcome: 'success',
        actorType: 'system',
        organizationId: conv.organizationId,
        clinicId: conv.clinicId,
        targetType: 'conversation',
        targetId: conv.id,
        after: { level, notified: people, waitedMinutes: waitedMin },
      });
    }
  }
  return n;
}

/** Daily Briefing: conversations waiting for an answer (escalated ones first). */
defineBriefingSource({
  key: 'messaging',
  permission: 'messaging.conversation.read',
  order: 20,
  async load(ctx, scope) {
    const rows = await ctx.tx
      .select({
        id: conversations.id,
        awaitingSince: conversations.awaitingSince,
        level: conversations.escalationLevel,
        patientId: conversations.patientId,
        assignedTo: conversations.assignedTo,
        firstContact: conversations.firstContact,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.clinicId, scope.clinicId),
          isNotNull(conversations.awaitingSince),
          isNull(conversations.deletedAt),
        ),
      )
      .orderBy(sql`${conversations.escalationLevel} desc`, asc(conversations.awaitingSince))
      .limit(20);
    const now = ctx.services.now().getTime();
    const names = await userNames(ctx.tx, rows.map((r) => r.assignedTo ?? '').filter(Boolean));
    return rows.map((r) => ({
      id: r.id,
      kind:
        r.level > 0
          ? 'messaging.escalated'
          : r.firstContact
            ? 'messaging.first_contact'
            : 'messaging.unanswered',
      severity: r.level >= 2 ? ('urgent' as const) : ('attention' as const),
      params: {
        minutes: Math.max(1, Math.round((now - r.awaitingSince!.getTime()) / 60_000)),
        owner: r.assignedTo ? (names.get(r.assignedTo) ?? '') : '',
      },
      href: `/mensagens/${r.id}`,
      at: r.awaitingSince!.toISOString(),
      patientId: r.patientId,
    }));
  },
});
