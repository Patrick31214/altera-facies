import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configurePasswordHashing, createUser, aadFor, emailAad, bootstrapFounder } from '@af/core';
import { cloneTestDatabase } from '@af/db/test-clone';
import { newId, withContext } from '@af/db';
import { DEAD_LETTER_QUEUE, defineJob, emailSend } from '@af/jobs';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { loadWorkerEnv } from '../src/env';
import { authCleanupHandler, partitionsHandler, reencryptAll } from '../src/handlers/maintenance';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime';
import { testPlatformEnv } from './platform-env';

configurePasswordHashing({ memoryCost: 4096, timeCost: 2 });
const key = (n: number) => Buffer.alloc(32, n).toString('base64');
let rt: WorkerRuntime;
let outbox: string;
const log = pino({ level: 'silent' });

const flaky = defineJob({ name: 'test.always_fails', queue: 'maintenance', schema: z.object({ id: z.string() }), idempotencyKey: (d) => d.id, attempts: 2, backoffMs: 20 });
const costly = defineJob({ name: 'test.costly', queue: 'spend', schema: z.object({ id: z.string() }), idempotencyKey: (d) => d.id, spend: { meter: 'ai.credit' } });

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  const { appUrl } = await cloneTestDatabase('worker');
  outbox = mkdtempSync(join(tmpdir(), 'af-mail-'));
  const env = loadWorkerEnv({
    NODE_ENV: 'test',
    DATABASE_URL: appUrl,
    REDIS_URL: inject('redisUrl'),
    ENCRYPTION_KEKS: `test:${key(7)}`,
    ENCRYPTION_ACTIVE_KEK: 'test',
    BLIND_INDEX_KEY: key(9),
    SECRET_KEY: key(3),
    MAIL_TRANSPORT: 'file',
    MAIL_OUTBOX_DIR: outbox,
    WORKER_CONCURRENCY: '4',
    ...testPlatformEnv(),
  });
  rt = await createWorkerRuntime(env, log, { prefix: `t${Date.now()}` });
  rt.jobs.register(flaky, () => Promise.reject(new Error('boom')));
  let ran = 0;
  rt.jobs.register(costly, () => Promise.resolve(++ran));
  await rt.jobs.start();
});
afterAll(() => rt.close());

describe('job conventions', () => {
  it('delivers e-mail through the queue exactly once per message id', async () => {
    const data = { messageId: 'mail-1', to: 'a@b.com', subject: 'Olá', text: 'corpo', kind: 'invitation' as const };
    await rt.queues.enqueue(emailSend, data);
    await rt.queues.enqueue(emailSend, data);
    const files = await until(() => {
      const f = readdirSync(outbox);
      return Promise.resolve(f.length ? f : null);
    });
    await new Promise((r) => setTimeout(r, 500));
    expect(readdirSync(outbox)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(outbox, files[0]!), 'utf8'))).toMatchObject({ to: 'a@b.com', kind: 'invitation' });
  });

  it('retries with backoff, then dead-letters and audits the failure', async () => {
    await rt.queues.enqueue(flaky, { id: 'x1' });
    const dead = await until(async () => (await rt.queues.queue(DEAD_LETTER_QUEUE).getJobs(['waiting', 'delayed', 'prioritized'])).find((j) => j.name === 'test.always_fails'));
    expect(dead.data).toMatchObject({ name: 'test.always_fails', error: 'boom', attemptsMade: 2 });
    const audits = await until(async () => {
      const r = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select * from audit_events where action = 'job.test.always_fails' and outcome = 'failure'`));
      return r.rows.length ? r.rows : null;
    });
    expect(audits).toHaveLength(1);
  });

  it('never starts costly work while spending is paused; the job waits in the dead-letter queue', async () => {
    await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute(sql`insert into spend_kill_switches (id, scope_type, reason) values (${newId()}, 'platform', 'test pause')`));
    await rt.queues.enqueue(costly, { id: 'c1' });
    const dead = await until(async () => (await rt.queues.queue(DEAD_LETTER_QUEUE).getJobs(['waiting'])).find((j) => j.name === 'test.costly'));
    expect(dead.data).toMatchObject({ error: 'spend_paused', attemptsMade: 1 });
    await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update spend_kill_switches set released_at = now()`));
  });
});

describe('maintenance jobs', () => {
  it('creates partitions and cleans expired secrets', async () => {
    const p = (await partitionsHandler({ services: rt.services } as never)) as { partitionsCreated: number };
    expect(p.partitionsCreated).toBeGreaterThanOrEqual(0);
    const userId = await withContext(rt.services.db, { scope: 'system' }, (tx) => createUser(tx, rt.services.crypto, { email: 'clean@x.com', displayName: 'Clean Me', password: null }));
    await withContext(rt.services.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`insert into auth_tokens (id, user_id, purpose, token_hash, expires_at) values (${newId()}, ${userId}, 'password_reset', ${Buffer.from('h1')}, now() - interval '1 minute')`),
    );
    const r = (await authCleanupHandler({ services: rt.services } as never)) as { authTokensDeleted: number };
    expect(r.authTokensDeleted).toBe(1);
  });

  it('re-encrypts every value after a data-key rotation and retires the old key', async () => {
    const userId = await withContext(rt.services.db, { scope: 'system' }, (tx) => createUser(tx, rt.services.crypto, { email: 'rotate@x.com', displayName: 'Rotate Me', password: null }));
    await rt.services.crypto.rotateDek();
    const result = await reencryptAll(rt.services, 2);
    expect(result.rewritten).toBeGreaterThanOrEqual(2);
    expect(result.retired).toBe(1);
    const row = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute<{ email_ciphertext: string }>(sql`select email_ciphertext from users where id = ${userId}`));
    const ct = row.rows[0]!.email_ciphertext;
    expect(ct.split('.')[1]).toBe(rt.services.crypto.activeDekId);
    expect(await rt.services.crypto.decrypt(ct, emailAad(userId))).toBe('rotate@x.com');
    expect(aadFor('users', 'email', userId)).toBe(emailAad(userId));
  });

  it('alerts the Founder once per limit and period when spending crosses the threshold', async () => {
    await bootstrapFounder(rt.services, { email: 'founder@x.com', displayName: 'Founder', password: 'correct horse battery staple 42' });
    await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
      await tx.execute(sql`insert into spend_limits (id, scope_type, meter_key, period, measure, limit_cents, alert_at_pct) values (${newId()}, 'platform', '*', 'month', 'cost', 1000, 50)`);
      await tx.execute(sql`insert into usage_prices (id, meter_key, unit_price_cents, unit_cost_cents) values (${newId()}, 'ai.credit', 10, 8)`);
      await rt.services.spend.record(tx, { orgId: null, meter: 'ai.credit', quantity: 100, idempotencyKey: 'alert-test', sourceType: 'job' });
    });
    const { spendAlertsHandler } = await import('../src/handlers/spend');
    const handler = spendAlertsHandler();
    expect(await handler({ services: rt.services } as never)).toEqual({ crossings: 1, sent: 1 });
    expect(await handler({ services: rt.services } as never)).toEqual({ crossings: 1, sent: 0 });
    // Delivered through the platform's notifications: in the Founder's inbox, urgent, pointing at the console.
    const inbox = await withContext(rt.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ category: string; priority: string; link: string; title: string }>(sql`select n.category, n.priority, n.link, n.title from notifications n join founder f on f.user_id = n.user_id`),
    );
    expect(inbox.rows).toEqual([{ category: 'founder.spend_alert', priority: 'urgent', link: '/founder/gastos', title: 'Gastos em 80% do limite' }]);
  });
});
