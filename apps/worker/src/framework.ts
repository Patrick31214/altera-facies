import { AppError, auditDetached, type Services } from '@af/core';
import { DEAD_LETTER_QUEUE, QUEUES, type JobDefinition, type JobQueues, type QueueName } from '@af/jobs';
import { UnrecoverableError, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { z } from 'zod';

export interface JobContext<D> {
  readonly data: D;
  readonly job: Job;
  readonly services: Services;
  readonly log: Logger;
  /** Stable key of this logical unit of work (use it for spend-ledger idempotency). */
  readonly idempotencyKey: string;
}

export type JobHandler<S extends z.ZodType = z.ZodType> = (ctx: JobContext<z.output<S>>) => Promise<unknown>;

interface Registration {
  readonly def: JobDefinition;
  readonly handler: JobHandler;
}

/**
 * Runs every registered job with the shared conventions:
 * payload validation, the spend guard before costly work (kill switch and limits; a blocked
 * job is not retried), retries with exponential backoff, the dead-letter queue after the last
 * attempt, and audit events (failures always; successes for jobs with audit 'all').
 */
export class JobRuntime {
  private readonly registrations = new Map<string, Registration>();
  private readonly workers: Worker[] = [];

  constructor(
    private readonly services: Services,
    private readonly queues: JobQueues,
    private readonly connection: ConnectionOptions,
    private readonly log: Logger,
    private readonly options: { concurrency: number; prefix?: string } = { concurrency: 8 },
  ) {}

  register<S extends z.ZodType>(def: JobDefinition<S>, handler: JobHandler<S>): this {
    if (this.registrations.has(def.name)) throw new Error(`job ${def.name} registered twice`);
    this.registrations.set(def.name, { def: def, handler: handler });
    return this;
  }

  /** Starts one BullMQ worker per queue that has registered jobs, and the repeatable schedules. */
  async start(): Promise<void> {
    const used = new Set([...this.registrations.values()].map((r) => r.def.queue));
    for (const queue of QUEUES.filter((q) => used.has(q))) {
      const worker = new Worker(queue, (job) => this.process(job), {
        connection: this.connection,
        prefix: this.options.prefix ?? 'af',
        concurrency: this.options.concurrency,
        lockDuration: Math.max(30_000, ...[...this.registrations.values()].filter((r) => r.def.queue === queue).map((r) => Math.min(r.def.timeoutMs, 10 * 60_000))),
      });
      worker.on('failed', (job, error) => void this.onFailed(queue, job, error));
      worker.on('error', (error) => this.log.error({ err: error, queue }, 'worker error'));
      this.workers.push(worker);
    }
    for (const { def } of this.registrations.values()) {
      if (!def.repeat) continue;
      await this.queues.queue(def.queue).upsertJobScheduler(
        def.name,
        { pattern: def.repeat.pattern, tz: 'UTC' },
        { name: def.name, data: { runAt: 'scheduled' }, opts: { attempts: def.attempts, backoff: { type: 'exponential', delay: def.backoffMs } } },
      );
    }
  }

  private async process(job: Job): Promise<unknown> {
    const reg = this.registrations.get(job.name);
    if (!reg) throw new UnrecoverableError(`no handler registered for ${job.name}`);
    const parsed = reg.def.schema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError(`invalid payload: ${parsed.error.message}`);
    const data = parsed.data as Record<string, unknown>;
    const idempotencyKey = job.data && (job.data as { runAt?: string }).runAt === 'scheduled' ? `${job.name}:${job.id ?? ''}` : reg.def.idempotencyKey(data);
    if (reg.def.spend) {
      try {
        await this.services.spend.assertAllowed({ orgId: (data.organizationId as string | undefined) ?? null, meter: reg.def.spend.meter });
      } catch (error) {
        // Paused or over the limit: never retried automatically; it waits in the dead-letter queue.
        if (error instanceof AppError) throw new UnrecoverableError(error.code);
        throw error;
      }
    }
    const started = Date.now();
    const result = await withTimeout(
      reg.handler({ data, job, services: this.services, log: this.log.child({ job: job.name, jobId: job.id }), idempotencyKey }),
      reg.def.timeoutMs,
      job.name,
    );
    if (reg.def.audit === 'all') {
      await auditDetached(this.services, {
        action: `job.${job.name}`,
        outcome: 'success',
        actorType: 'system',
        targetType: 'job',
        targetId: job.id ?? null,
        metadata: { attempt: job.attemptsMade + 1, durationMs: Date.now() - started, result: summarize(result) },
      });
    }
    return result;
  }

  private async onFailed(queue: QueueName, job: Job | undefined, error: Error): Promise<void> {
    if (!job) return;
    const reg = this.registrations.get(job.name);
    const attempts = job.opts.attempts ?? reg?.def.attempts ?? 1;
    const final = error instanceof UnrecoverableError || error.name === 'UnrecoverableError' || job.attemptsMade >= attempts;
    this.log.warn({ job: job.name, jobId: job.id, attempt: job.attemptsMade, final, err: error.message }, 'job failed');
    if (!final) return;
    await this.queues.queue(DEAD_LETTER_QUEUE).add(
      job.name,
      { queue, name: job.name, jobId: job.id, data: job.data as unknown, error: error.message, attemptsMade: job.attemptsMade, failedAt: new Date().toISOString() },
      { jobId: `dlq__${job.id ?? Date.now()}`, removeOnComplete: false, removeOnFail: false },
    );
    await auditDetached(this.services, {
      action: `job.${job.name}`,
      outcome: 'failure',
      actorType: 'system',
      targetType: 'job',
      targetId: job.id ?? null,
      reason: error.message.slice(0, 300),
      metadata: { queue, attemptsMade: job.attemptsMade, deadLettered: true },
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${name} timed out after ${ms} ms`)), ms);
    }),
  ]);
}

function summarize(result: unknown): unknown {
  if (result === undefined || result === null) return null;
  const s = JSON.stringify(result);
  return s.length > 2_000 ? `${s.slice(0, 2_000)}…` : result;
}
