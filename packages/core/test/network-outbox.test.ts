import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { DELIVER_JOB } from '../src/platform/notifications';
import { NETWORK_NOTIFICATIONS_DISPATCH_JOB, dispatchNetworkOutbox, notifyNetwork, type NetworkNotification } from '../src/index';
import { createHarness, makeUser, type Harness } from './harness';

/**
 * Build 4 — network notifications created outside an action go through an outbox: the inbox row
 * and the outbox row are written in the caller's transaction, and the dispatch job publishes them
 * in realtime and queues their delivery only once committed. No timers.
 */
let h: Harness;
let userId: string;
const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const note = (key: string, extra: Partial<NetworkNotification> = {}): NetworkNotification => ({
  userIds: [userId],
  category: 'partners',
  kind: 'test.kind',
  title: { 'pt-BR': 'Título', en: 'Title', es: 'Título' },
  body: { 'pt-BR': 'Corpo', en: 'Body', es: 'Cuerpo' },
  link: '/parceiro/repasses',
  dedupeKey: key,
  ...extra,
});
const outbox = () => sys((tx) => tx.execute<{ notification_id: string; dispatched_at: Date | null; attempts: number }>(sql`select notification_id, dispatched_at, attempts from network_notification_outbox order by created_at, id`)).then((r) => r.rows);
const delivers = () => h.services.jobs.jobs.filter((j) => j.name === DELIVER_JOB);

beforeAll(async () => {
  h = await createHarness('network_outbox');
  userId = await makeUser(h, 'parceira@rede.com', 'Parceira');
});
afterAll(() => h.close());

describe('network notifications outside an action', () => {
  it('are written with an outbox row and dispatched only after the transaction committed', async () => {
    h.services.jobs.jobs.length = 0;
    h.services.realtime.published.length = 0;
    await sys((tx) => notifyNetwork(tx, h.services, note('a')));
    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dispatched_at).toBeNull();
    // Nothing announced yet: only the nudge for the dispatch job.
    expect(delivers()).toHaveLength(0);
    expect(h.services.realtime.published).toHaveLength(0);
    const nudge = h.services.jobs.jobs.find((j) => j.name === NETWORK_NOTIFICATIONS_DISPATCH_JOB)!;
    expect(nudge).toMatchObject({ delayMs: 5_000 });
    expect((nudge.data as { runAt: string }).runAt).toMatch(/^nudge:\d+$/);

    expect(await dispatchNetworkOutbox(h.services)).toEqual({ dispatched: 1 });
    expect(delivers()).toEqual([expect.objectContaining({ data: { notificationId: rows[0]!.notification_id, channel: 'all' } })]);
    expect(h.services.realtime.published).toEqual([expect.objectContaining({ channel: `user:${userId}`, event: expect.objectContaining({ type: 'notification.created' }) })]);
    expect((await outbox())[0]).toMatchObject({ attempts: 1 });
    expect((await outbox())[0]!.dispatched_at).not.toBeNull();
    // Already dispatched: never twice.
    expect(await dispatchNetworkOutbox(h.services)).toEqual({ dispatched: 0 });
    expect(delivers()).toHaveLength(1);
  });

  it('leave nothing behind when the transaction rolls back', async () => {
    const before = (await outbox()).length;
    await expect(
      sys(async (tx) => {
        await notifyNetwork(tx, h.services, note('rolled-back'));
        throw new Error('the caller failed');
      }),
    ).rejects.toThrow('the caller failed');
    expect(await outbox()).toHaveLength(before);
    const inbox = await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications where source_id = 'rolled-back'`));
    expect(inbox.rows[0]!.n).toBe(0);
    expect(await dispatchNetworkOutbox(h.services)).toEqual({ dispatched: 0 });
  });

  it('the same dedupe key never notifies twice; actions keep their after-commit hook', async () => {
    const before = (await outbox()).length;
    await sys((tx) => notifyNetwork(tx, h.services, note('a')));
    expect(await outbox()).toHaveLength(before);
    const hooks: (() => Promise<void>)[] = [];
    h.services.jobs.jobs.length = 0;
    await sys((tx) => notifyNetwork(tx, h.services, note('in-action', { afterCommit: (fn) => hooks.push(fn) })));
    expect(await outbox()).toHaveLength(before);
    expect(hooks).toHaveLength(1);
    expect(delivers()).toHaveLength(0);
    for (const fn of hooks) await fn();
    expect(delivers()).toHaveLength(1);
    expect(h.services.jobs.jobs.some((j) => j.name === NETWORK_NOTIFICATIONS_DISPATCH_JOB)).toBe(false);
  });

  it('a queue outage never fails the caller; the scheduled run dispatches in batches, oldest first', async () => {
    const enqueue = h.services.jobs.enqueue.bind(h.services.jobs);
    Object.assign(h.services.jobs, { enqueue: () => Promise.reject(new Error('redis down')) });
    try {
      await sys((tx) => notifyNetwork(tx, h.services, note('b')));
      await sys((tx) => notifyNetwork(tx, h.services, note('c')));
    } finally {
      Object.assign(h.services.jobs, { enqueue });
    }
    expect((await outbox()).filter((r) => r.dispatched_at === null)).toHaveLength(2);
    expect(await dispatchNetworkOutbox(h.services, 1)).toEqual({ dispatched: 1 });
    expect(await dispatchNetworkOutbox(h.services, 1)).toEqual({ dispatched: 1 });
    expect(await dispatchNetworkOutbox(h.services)).toEqual({ dispatched: 0 });
    // Nobody to tell: no rows at all.
    await sys((tx) => notifyNetwork(tx, h.services, note('nobody', { userIds: [] })));
    expect((await outbox()).filter((r) => r.dispatched_at === null)).toHaveLength(0);
  });

  it('an outbox row whose inbox row is gone is only marked done', async () => {
    await sys((tx) => tx.execute(sql`insert into network_notification_outbox (notification_id, user_id) values (af_uuidv7(), ${userId})`));
    h.services.jobs.jobs.length = 0;
    expect(await dispatchNetworkOutbox(h.services)).toEqual({ dispatched: 1 });
    expect(delivers()).toHaveLength(0);
  });
});
