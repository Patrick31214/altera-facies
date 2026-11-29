import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRedis, type RedisHandle } from '@af/testing';
import { JobQueues, redisConnection } from './enqueue';
import { defineJob, jobIdFor } from './define';
import { ALL_JOBS, emailSend } from './jobs';

let redis: RedisHandle;
beforeAll(async () => {
  redis = await startRedis();
});
afterAll(() => redis.stop());

describe('job conventions', () => {
  it('validates names and derives safe, deterministic job ids', () => {
    expect(() => defineJob({ name: 'Bad Name', queue: 'email', schema: emailSend.schema, idempotencyKey: () => 'x' })).toThrow();
    expect(jobIdFor(emailSend, 'msg-1')).toBe('email.send__msg-1');
    expect(jobIdFor(emailSend, 'has:colon')).toMatch(/^email\.send__[0-9a-f]{64}$/);
    expect(new Set(ALL_JOBS.map((j) => j.name)).size).toBe(ALL_JOBS.length);
  });

  it('enqueues once per idempotency key and rejects invalid payloads', async () => {
    const queues = new JobQueues(redisConnection(redis.url), `t${Date.now()}`);
    const data = { messageId: 'm-1', to: 'a@b.com', subject: 's', text: 't', kind: 'invitation' as const };
    const a = await queues.enqueue(emailSend, data);
    const b = await queues.enqueue(emailSend, data);
    expect(a).toBe(b);
    const counts = await queues.counts();
    expect((counts.email?.waiting ?? 0) + (counts.email?.delayed ?? 0)).toBe(1);
    await expect(queues.enqueue(emailSend, { ...data, to: 'not-an-email' })).rejects.toThrow();
    await queues.close();
  });

  it('parses redis URLs', () => {
    expect(redisConnection('rediss://user:p%40ss@cache.internal:6380/2')).toMatchObject({ host: 'cache.internal', port: 6380, username: 'user', password: 'p@ss', db: 2, tls: {} });
    expect(redisConnection('redis://localhost')).toMatchObject({ port: 6379, db: 0, tls: undefined });
  });
});
