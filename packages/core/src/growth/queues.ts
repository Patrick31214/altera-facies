import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { founder, newId, salesAgents, workQueueItems, workQueueSettings, withContext, type Tx, type WorkQueue } from '@af/db';
import type { Services } from '../actions/types';
import { L } from '../i18n/index';
import { notifyNetwork } from '../network/notify';

/** Work queues with SLAs: every item has an owner and a due time; breaches escalate (law 10). */
export const QUEUES: readonly WorkQueue[] = ['lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom'];

export const DEFAULT_SLA: Record<WorkQueue, { slaMinutes: number; warnMinutes: number; escalate: boolean }> = {
  lead_contact: { slaMinutes: 24 * 60, warnMinutes: 120, escalate: true },
  demo_follow_up: { slaMinutes: 24 * 60, warnMinutes: 120, escalate: true },
  trial_follow_up: { slaMinutes: 72 * 60, warnMinutes: 240, escalate: true },
  waitlist_invite: { slaMinutes: 48 * 60, warnMinutes: 240, escalate: false },
  custom: { slaMinutes: 24 * 60, warnMinutes: 60, escalate: true },
};


export async function queueSettings(tx: Tx, queue: WorkQueue) {
  const [row] = await tx.select().from(workQueueSettings).where(and(eq(workQueueSettings.queue, queue), isNull(workQueueSettings.deletedAt)));
  return row ? { slaMinutes: row.slaMinutes, warnMinutes: row.warnMinutes, escalate: row.escalate } : DEFAULT_SLA[queue];
}

/** Opens an item (one open item per queue and subject; a second call is a no-op). */
export async function openQueueItem(
  tx: Tx,
  input: { queue: WorkQueue; subjectType: 'lead' | 'waitlist_entry' | 'none'; subjectId: string | null; title: string; assigneeUserId: string | null; now: Date; dueAt?: Date },
): Promise<string | null> {
  const sla = await queueSettings(tx, input.queue);
  const id = newId();
  const r = await tx
    .insert(workQueueItems)
    .values({
      id,
      queue: input.queue,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      title: input.title.slice(0, 300),
      assigneeUserId: input.assigneeUserId,
      dueAt: input.dueAt ?? new Date(input.now.getTime() + sla.slaMinutes * 60_000),
    })
    .onConflictDoNothing()
    .returning({ id: workQueueItems.id });
  return r[0]?.id ?? null;
}

export async function closeQueueItems(tx: Tx, subjectId: string, by: string | null, now: Date, queue?: WorkQueue): Promise<number> {
  const r = await tx
    .update(workQueueItems)
    .set({ status: 'done', doneAt: now, doneBy: by })
    .where(and(eq(workQueueItems.subjectId, subjectId), eq(workQueueItems.status, 'open'), queue ? eq(workQueueItems.queue, queue) : undefined))
    .returning({ id: workQueueItems.id });
  return r.length;
}

/** Reassigns the open items of a subject (lead re-assigned). */
export async function reassignQueueItems(tx: Tx, subjectId: string, assignee: string | null): Promise<void> {
  await tx.update(workQueueItems).set({ assigneeUserId: assignee }).where(and(eq(workQueueItems.subjectId, subjectId), eq(workQueueItems.status, 'open')));
}

const itemLink = (id: string) => `/founder/agentes/filas?item=${id}`;

/**
 * Warns before the deadline, marks breaches and escalates them to the assignee's manager (or the
 * Founder when nobody else is above). Every item ends with a named owner (law 10).
 */
export async function scanQueues(services: Services, limit = 500): Promise<{ warned: number; breached: number; escalated: number }> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const now = services.now();
    let warned = 0;
    let breached = 0;
    let escalated = 0;
    const [f] = await tx.select({ userId: founder.userId }).from(founder).limit(1);
    const due = await tx
      .select()
      .from(workQueueItems)
      .where(and(eq(workQueueItems.status, 'open'), isNull(workQueueItems.deletedAt), isNull(workQueueItems.breachedAt), lte(workQueueItems.dueAt, new Date(now.getTime() + 24 * 3_600_000))))
      .orderBy(workQueueItems.dueAt)
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const item of due) {
      const sla = await queueSettings(tx, item.queue);
      if (item.dueAt <= now) {
        let target: string | null = null;
        if (sla.escalate) {
          const [agent] = item.assigneeUserId
            ? await tx.select({ manager: salesAgents.managerUserId }).from(salesAgents).where(and(eq(salesAgents.userId, item.assigneeUserId), isNull(salesAgents.deletedAt)))
            : [];
          target = agent?.manager ?? f?.userId ?? null;
          if (target === item.assigneeUserId) target = f?.userId && f.userId !== item.assigneeUserId ? f.userId : null;
        }
        // Unowned items are always escalated, so someone named is responsible.
        if (!target && !item.assigneeUserId) target = f?.userId ?? null;
        await tx
          .update(workQueueItems)
          .set({ breachedAt: now, ...(target ? { escalatedToUserId: target, escalatedAt: now, ...(item.assigneeUserId ? {} : { assigneeUserId: target }) } : {}) })
          .where(eq(workQueueItems.id, item.id));
        breached++;
        if (item.assigneeUserId) {
          await notifyNetwork(tx, services, {
            userIds: [item.assigneeUserId],
            category: 'sales',
            kind: 'queue.breached',
            title: L('Prazo vencido', 'Deadline missed', 'Plazo vencido'),
            body: L(item.title, item.title, item.title),
            link: itemLink(item.id),
            dedupeKey: `queue.breached:${item.id}`,
          });
        }
        if (target) {
          escalated++;
          await notifyNetwork(tx, services, {
            userIds: [target],
            category: 'sales',
            kind: 'queue.escalated',
            title: L('Item escalado para você', 'Item escalated to you', 'Elemento escalado a usted'),
            body: L(item.title, item.title, item.title),
            link: itemLink(item.id),
            dedupeKey: `queue.escalated:${item.id}`,
          });
        }
      } else if (!item.warnedAt && item.dueAt.getTime() - sla.warnMinutes * 60_000 <= now.getTime()) {
        await tx.update(workQueueItems).set({ warnedAt: now }).where(eq(workQueueItems.id, item.id));
        warned++;
        if (item.assigneeUserId) {
          await notifyNetwork(tx, services, {
            userIds: [item.assigneeUserId],
            category: 'sales',
            kind: 'queue.warning',
            title: L('Prazo perto de vencer', 'Deadline coming up', 'Plazo por vencer'),
            body: L(item.title, item.title, item.title),
            link: itemLink(item.id),
            dedupeKey: `queue.warning:${item.id}`,
          });
        }
      }
    }
    return { warned, breached, escalated };
  });
}

/** Tomorrow's demos: a reminder to each owner (once per lead and demo time). */
export async function remindDemos(services: Services): Promise<number> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const now = services.now();
    const r = await tx.execute<{ id: string; owner_user_id: string; demo_at: Date; clinic_name: string | null }>(sql`
      select id, owner_user_id, demo_at, clinic_name from leads
      where deleted_at is null and stage = 'demo_scheduled' and owner_user_id is not null
        and demo_at > ${now.toISOString()}::timestamptz and demo_at <= ${new Date(now.getTime() + 36 * 3_600_000).toISOString()}::timestamptz`);
    for (const l of r.rows) {
      const when = new Date(l.demo_at).toISOString();
      await notifyNetwork(tx, services, {
        userIds: [l.owner_user_id],
        category: 'sales',
        kind: 'lead.demo_tomorrow',
        title: L('Demo amanhã', 'Demo tomorrow', 'Demo mañana'),
        body: L(l.clinic_name ?? 'Demo', l.clinic_name ?? 'Demo', l.clinic_name ?? 'Demo'),
        link: `/founder/agentes/leads/${l.id}`,
        dedupeKey: `lead.demo_tomorrow:${l.id}:${when}`,
      });
    }
    return r.rows.length;
  });
}
