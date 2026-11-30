import {
  FieldEncryption,
  PaymentsRouter,
  PermissionEngine,
  paymentsConfigFromEnv,
  SpendGuard,
  defaultCoreConfig,
  type ChallengeStore,
  type Mailer,
  type Services,
} from '@af/core';
import { createDatabase, listen, type Database, type Listener } from '@af/db';
import { JobQueues, emailSend, redisConnection, authCleanup, partitionsEnsure, proposalsExpire, reencrypt, spendAlerts } from '@af/jobs';
import type { ConnectionOptions } from 'bullmq';
import type { Logger } from 'pino';
import { randomUUID } from 'node:crypto';
import type { WorkerEnv } from './env';
import { JobRuntime } from './framework';
import { emailHandler } from './handlers/email';
import { authCleanupHandler, partitionsHandler, proposalsExpireHandler, reencryptHandler } from './handlers/maintenance';
import { spendAlertsHandler } from './handlers/spend';
// Build 4 — payments, subscription charging, growth and network
import { registerNetworkJobs } from './handlers/network';
import { registerPartnerJobs } from './handlers/partners';

export interface WorkerRuntime {
  readonly services: Services;
  readonly database: Database;
  readonly queues: JobQueues;
  readonly jobs: JobRuntime;
  close(): Promise<void>;
}

/** Challenges are an API concern; the worker never handles WebAuthn ceremonies. */
const noChallenges: ChallengeStore = {
  put: () => Promise.reject(new Error('not available in the worker')),
  take: () => Promise.resolve(null),
};

export async function createWorkerRuntime(env: WorkerEnv, log: Logger, opts: { prefix?: string } = {}): Promise<WorkerRuntime> {
  const database = createDatabase({ url: env.DATABASE_URL, max: Math.max(4, env.WORKER_CONCURRENCY + 2), applicationName: 'af-worker' });
  const connection: ConnectionOptions = redisConnection(env.REDIS_URL);
  const queues = new JobQueues(connection, opts.prefix);
  const crypto = new FieldEncryption(database.db, { keks: env.ENCRYPTION_KEKS, activeKekId: env.ENCRYPTION_ACTIVE_KEK, blindIndexKey: env.BLIND_INDEX_KEY });
  await crypto.init();
  const permissions = new PermissionEngine(database.db);
  const listener: Listener = listen(env.DATABASE_URL, 'af_perm_invalidate', (p) => permissions.invalidate(p), () => permissions.invalidate('*'), (err) => log.error({ err }, 'listener error'));
  const mailer: Mailer = { send: async (m) => void (await queues.enqueue(emailSend, { messageId: randomUUID(), to: m.to, subject: m.subject, text: m.text, kind: m.kind })) };
  const services: Services = {
    db: database.db,
    permissions,
    crypto,
    mailer,
    config: defaultCoreConfig({ environment: env.NODE_ENV, appUrl: env.PUBLIC_APP_URL, secretKey: env.SECRET_KEY }),
    spend: new SpendGuard(database.db),
    challenges: noChallenges,
    // Build 4: the payments layer; provider credentials come from the environment only.
    payments: new PaymentsRouter(paymentsConfigFromEnv(process.env)),
    now: () => new Date(),
  };
  const jobs = new JobRuntime(services, queues, connection, log, { concurrency: env.WORKER_CONCURRENCY, prefix: opts.prefix });
  jobs
    .register(emailSend, emailHandler(env))
    .register(partitionsEnsure, partitionsHandler)
    .register(authCleanup, authCleanupHandler)
    .register(proposalsExpire, proposalsExpireHandler)
    .register(reencrypt, reencryptHandler)
    .register(
      spendAlerts,
      spendAlertsHandler(async (to, subject, text) => {
        await queues.enqueue(emailSend, { messageId: randomUUID(), to, subject, text, kind: 'spend_alert' });
      }),
    );
  registerNetworkJobs(jobs);
  registerPartnerJobs(jobs);
  return {
    services,
    database,
    queues,
    jobs,
    close: async () => {
      await jobs.close();
      await queues.close();
      await listener.close();
      await database.close();
    },
  };
}
