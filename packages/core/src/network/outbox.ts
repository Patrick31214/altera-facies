import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { networkNotificationOutbox, newId, notifications, withContext, type Tx } from '@af/db';
import type { Services } from '../actions/types';
import { DELIVER_JOB } from '../platform/notifications';
import { userChannel } from '../platform/realtime';

/**
 * The outbox of network notifications created outside an action (billing and payment jobs,
 * provider notifications, maintenance). Those callers have no after-commit hook, so the inbox rows
 * are written in their transaction together with one outbox row each; `dispatchNetworkOutbox`
 * (the worker's `network.notifications_dispatch` job, every minute and right after a write) then
 * publishes them in realtime and queues their delivery. Only committed rows are ever seen, and a
 * rolled-back transaction leaves nothing behind: no timers, nothing announced that did not happen.
 */
export const DISPATCH_JOB = 'network.notifications_dispatch';

/** Records the notifications for dispatch, in the caller's transaction. */
export async function enqueueOutbox(tx: Tx, services: Pick<Services, 'jobs' | 'now'>, rows: readonly { id: string; userId: string }[]): Promise<void> {
  if (!rows.length) return;
  await tx
    .insert(networkNotificationOutbox)
    .values(rows.map((r) => ({ id: newId(), notificationId: r.id, userId: r.userId })))
    .onConflictDoNothing();
  // A nudge so the dispatch usually runs within seconds; if it runs before the commit (or Redis is
  // unavailable) the scheduled run picks the rows up. Never fails the caller's transaction.
  const bucket = Math.floor(services.now().getTime() / 5_000);
  await services.jobs.enqueue(DISPATCH_JOB, { runAt: `nudge:${bucket}` }, { delayMs: 5_000 }).catch(() => undefined);
}

/** Publishes and queues delivery of committed outbox rows (oldest first). Safe to run concurrently. */
export async function dispatchNetworkOutbox(services: Pick<Services, 'db' | 'jobs' | 'realtime'>, limit = 500): Promise<{ dispatched: number }> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    // Rows another run is dispatching are skipped, never published twice.
    const pending = await tx
      .select()
      .from(networkNotificationOutbox)
      .where(and(isNull(networkNotificationOutbox.dispatchedAt), isNull(networkNotificationOutbox.deletedAt)))
      .orderBy(asc(networkNotificationOutbox.createdAt), asc(networkNotificationOutbox.id))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (!pending.length) return { dispatched: 0 };
    const rows = await tx
      .select({ id: notifications.id, userId: notifications.userId, title: notifications.title, link: notifications.link, category: notifications.category, priority: notifications.priority, createdAt: notifications.createdAt })
      .from(notifications)
      .where(inArray(notifications.id, pending.map((p) => p.notificationId)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const p of pending) {
      const n = byId.get(p.notificationId);
      // Every outbox row is written with its inbox row; a row fixed away by hand is only marked done.
      if (n) {
        await services.realtime.publish(userChannel(n.userId), {
          type: 'notification.created',
          data: { id: n.id, title: n.title, link: n.link, category: n.category, priority: n.priority, createdAt: n.createdAt.toISOString() },
        });
        await services.jobs.enqueue(DELIVER_JOB, { notificationId: n.id, channel: 'all' });
      }
      await tx
        .update(networkNotificationOutbox)
        .set({ dispatchedAt: sql`now()`, attempts: sql`${networkNotificationOutbox.attempts} + 1` })
        .where(eq(networkNotificationOutbox.id, p.id));
    }
    return { dispatched: pending.length };
  });
}
