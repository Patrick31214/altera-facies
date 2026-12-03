import type { JobQueues } from './enqueue';
import { ALL_JOBS } from './jobs';
import type { JobDefinition } from './define';

/** Adapts JobQueues to the domain's JobEnqueuer (enqueue by job name, validated by its schema). */
export class QueueJobEnqueuer {
  private readonly byName = new Map<string, JobDefinition>(ALL_JOBS.map((j) => [j.name, j as JobDefinition]));
  constructor(private readonly queues: JobQueues, extra: readonly JobDefinition[] = []) {
    for (const j of extra) this.byName.set(j.name, j);
  }
  register(...defs: JobDefinition[]): this {
    for (const d of defs) this.byName.set(d.name, d);
    return this;
  }
  enqueue(name: string, data: unknown, opts: { delayMs?: number } = {}): Promise<string> {
    const def = this.byName.get(name);
    if (!def) return Promise.reject(new Error(`unknown job ${name}`));
    return this.queues.enqueue(def, data, opts);
  }
}
