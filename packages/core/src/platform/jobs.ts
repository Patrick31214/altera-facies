/**
 * The domain's door to background work. Actions enqueue jobs by name after their transaction
 * commits (`ctx.afterCommit`); apps/api and apps/worker wire it to the BullMQ queues of
 * @af/jobs, tests use `MemoryJobEnqueuer`.
 */
export interface JobEnqueuer {
  enqueue(jobName: string, data: unknown, opts?: { readonly delayMs?: number }): Promise<string>;
}

export class MemoryJobEnqueuer implements JobEnqueuer {
  readonly jobs: { name: string; data: unknown; delayMs?: number | undefined }[] = [];
  enqueue(name: string, data: unknown, opts: { delayMs?: number } = {}): Promise<string> {
    this.jobs.push({ name, data, delayMs: opts.delayMs });
    return Promise.resolve(`${name}:${this.jobs.length}`);
  }
  take(name: string) {
    const out = this.jobs.filter((j) => j.name === name);
    this.jobs.splice(0, this.jobs.length, ...this.jobs.filter((j) => j.name !== name));
    return out;
  }
}
