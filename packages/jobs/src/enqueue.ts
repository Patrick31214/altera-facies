import { Queue, type ConnectionOptions } from 'bullmq';
import type { z } from 'zod';
import { DEAD_LETTER_QUEUE, QUEUES, jobIdFor, type JobDefinition, type QueueName } from './define';

/** Producer side: one BullMQ Queue per queue name, sharing a connection config. */
export class JobQueues {
  private readonly queues = new Map<string, Queue>();

  constructor(
    private readonly connection: ConnectionOptions,
    private readonly prefix = 'af',
  ) {}

  queue(name: QueueName | typeof DEAD_LETTER_QUEUE): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.connection, prefix: this.prefix });
      this.queues.set(name, q);
    }
    return q;
  }

  /** Enqueues validated work; the same idempotency key never produces two jobs. */
  async enqueue<S extends z.ZodType>(job: JobDefinition<S>, data: z.input<S>, opts: { delayMs?: number } = {}): Promise<string> {
    const parsed = job.schema.parse(data);
    const jobId = jobIdFor(job, job.idempotencyKey(parsed));
    await this.queue(job.queue).add(job.name, parsed, {
      jobId,
      attempts: job.attempts,
      backoff: { type: 'exponential', delay: job.backoffMs },
      removeOnComplete: { age: job.keepCompletedSeconds },
      removeOnFail: { age: 30 * 86_400 },
      ...(opts.delayMs ? { delay: opts.delayMs } : {}),
    });
    return jobId;
  }

  async counts(): Promise<Record<string, Record<string, number>>> {
    const out: Record<string, Record<string, number>> = {};
    for (const name of [...QUEUES, DEAD_LETTER_QUEUE] as const) {
      out[name] = await this.queue(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
    }
    return out;
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

/** Parses redis://[:password@]host:port[/db] into BullMQ connection options. */
export function redisConnection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
