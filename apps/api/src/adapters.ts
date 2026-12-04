import { randomUUID } from 'node:crypto';
import type { ChallengeStore, MailMessage, Mailer } from '@af/core';
import { emailSend, type JobQueues } from '@af/jobs';
import type { Redis } from 'ioredis';

/** WebAuthn challenges in Valkey: single use (GETDEL) and short-lived. */
export class RedisChallengeStore implements ChallengeStore {
  constructor(private readonly redis: Redis) {}
  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(`af:chal:${key}`, value, 'EX', ttlSeconds);
  }
  async take(key: string): Promise<string | null> {
    return this.redis.getdel(`af:chal:${key}`);
  }
}

/** Sends e-mail through the worker's `email` queue (retries, dead-letter, audit). */
export class QueueMailer implements Mailer {
  constructor(private readonly queues: JobQueues) {}
  async send(message: MailMessage): Promise<void> {
    await this.queues.enqueue(emailSend, { messageId: randomUUID(), to: message.to, subject: message.subject, text: message.text, kind: message.kind, ...(message.listUnsubscribeUrl ? { listUnsubscribeUrl: message.listUnsubscribeUrl } : {}) });
  }
}
